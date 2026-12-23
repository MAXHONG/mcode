import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import type { ConnectorDocumentCheck, ConnectorDocumentRef } from "#src/connectors/driver.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { failureKind } from "./apiErrors.js";
import {
  countOf,
  fieldsOf,
  flagOf,
  listOf,
  optionalText,
  platformChanged,
  secondsOf,
  textOf,
} from "./payload.js";
import { decodeListed, type DocumentId } from "./remoteIds.js";
import { PERMISSION_CHECK_SCOPE } from "./scopes.js";

const MAX_PER_REQUEST = 200;

/** 标题、链接和版本都从这一个接口取，列目录和打开正文才会得到同样的版本。 */
export interface DocumentFacts {
  title: string | null;
  url: string | null;
  version: string;
  modifiedAt: number;
}

export interface FactsRequest {
  /** 除了能读的几种，还可以问文件夹。 */
  type: string;
  token: string;
}

export interface FactsAnswer {
  /** 键见 factsKey。 */
  found: ReadonlyMap<string, DocumentFacts>;
  /** 平台说读不到的，值是原因。 */
  failed: ReadonlyMap<string, ConnectorIssueCode>;
}

export function factsKey({ type, token }: FactsRequest): string {
  return `${type}:${token}`;
}

export async function readFacts(
  api: FeishuApi,
  documents: readonly FactsRequest[],
  scope: CallScope,
): Promise<FactsAnswer> {
  const found = new Map<string, DocumentFacts>();
  const failed = new Map<string, ConnectorIssueCode>();
  for (let start = 0; start < documents.length; start += MAX_PER_REQUEST) {
    const batch = documents.slice(start, start + MAX_PER_REQUEST);
    const data = await api.data(
      {
        route: "document-facts",
        method: "POST",
        path: "/drive/v1/metas/batch_query",
        body: {
          request_docs: batch.map(({ token, type }) => ({ doc_token: token, doc_type: type })),
          with_url: true,
        },
      },
      scope,
    );
    const failures = new Map(
      listOf(data.failed_list ?? []).map((item) => {
        const { token, code } = fieldsOf(item);
        return [textOf(token), countOf(code)] as const;
      }),
    );
    for (const item of listOf(data.metas ?? [])) {
      const meta = fieldsOf(item);
      const key = factsKey({ type: textOf(meta.doc_type), token: textOf(meta.doc_token) });
      const edited = secondsOf(meta.latest_modify_time);
      found.set(key, {
        title: optionalText(meta.title),
        url: webUrl(meta.url),
        version: String(edited),
        modifiedAt: edited * 1000,
      });
    }
    for (const document of batch) {
      const key = factsKey(document);
      if (found.has(key)) continue;
      const code = failures.get(document.token);
      // 每一篇都必须有交代，否则分不清是没有权限还是接口变了。
      if (code === undefined) throw platformChanged();
      failed.set(key, issueOf(code));
    }
  }
  return { found, failed };
}

function issueOf(code: number): ConnectorIssueCode {
  const kind = failureKind(code, 200);
  return kind === "transient" || kind === "token-invalid" ? "platform-failed" : kind;
}

export async function readFactsOf(
  api: FeishuApi,
  document: FactsRequest,
  scope: CallScope,
): Promise<DocumentFacts> {
  const { found, failed } = await readFacts(api, [document], scope);
  const facts = found.get(factsKey(document));
  if (facts) return facts;
  throw new ConnectorError(failed.get(factsKey(document)) ?? "platform-changed");
}

/** 逐篇核实没列到的文档。其他原因说不清还在不在，不返回，等下一轮。 */
export async function verifyDocuments(
  api: FeishuApi,
  documents: readonly ConnectorDocumentRef[],
  scope: CallScope,
): Promise<ConnectorDocumentCheck[]> {
  const known = documents.map(({ remoteId }) => ({ remoteId, id: decodeListed(remoteId) }));
  const { found, failed } = await readFacts(
    api,
    known.map(({ id }) => id),
    scope,
  );
  return known.flatMap(({ remoteId, id }): ConnectorDocumentCheck[] => {
    if (found.has(factsKey(id))) return [{ remoteId, state: "present" }];
    const issue = failed.get(factsKey(id));
    if (issue === "document-removed") return [{ remoteId, state: "removed" }];
    if (issue === "document-forbidden") return [{ remoteId, state: "no-access" }];
    return [];
  });
}

/**
 * 所有者可以只让人看、不让复制或下载；这样的文档不读正文。没有这项检查权限，或者检查本身
 * 失败时照常打开：读取接口自己还会按本人的权限判断。
 */
export async function assertCopyAllowed(
  api: FeishuApi,
  document: DocumentId,
  scope: CallScope,
): Promise<void> {
  const { scopes } = await api.account(scope);
  if (!scopes.includes(PERMISSION_CHECK_SCOPE)) return;
  const [copy, download] = await Promise.all([
    isAllowed(api, document, "copy", scope),
    isAllowed(api, document, "export", scope),
  ]);
  if (copy === false || download === false) throw new ConnectorError("document-restricted");
}

/** 检查不了时返回 null。 */
export async function isAllowed(
  api: FeishuApi,
  { type, token }: DocumentId,
  action: "copy" | "export" | "manage_public",
  scope: CallScope,
): Promise<boolean | null> {
  try {
    const data = await api.data(
      {
        route: "permission-check",
        path: `/drive/v1/permissions/${token}/members/auth`,
        query: { type, action },
      },
      scope,
    );
    return flagOf(data.auth_result);
  } catch (error) {
    if (scope.signal.aborted || !(error instanceof ConnectorError)) throw error;
    // 账号级的问题马上也会挡住正文请求，不必再试。
    if (ACCOUNT_ISSUES.has(error.code)) throw error;
    return null;
  }
}

/** 与具体哪篇文档无关的失败。 */
export const ACCOUNT_ISSUES: ReadonlySet<ConnectorIssueCode> = new Set([
  "signed-out",
  "offline",
  "rate-limited",
  "quota-exceeded",
  "blocked-by-admin",
  "app-unavailable",
  "credential-unavailable",
  "interrupted",
]);

/** 出处链接只接受 https。 */
export function webUrl(value: unknown): string | null {
  const url = optionalText(value);
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;
}
