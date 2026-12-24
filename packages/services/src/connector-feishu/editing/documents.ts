import { ConnectorError, type EditAccess, type EditAction, type EditableKind } from "@mcode/shared";
import type {
  ConnectorDocumentRef,
  EditAbilities,
  EditableDocument,
} from "#src/connectors/editingData.js";
import type { CallScope, FeishuApi } from "../apiClient.js";
import { readBitableInfo } from "../bitable.js";
import { isAllowed, readFactsOf, webUrl } from "../documentFacts.js";
import { createExpiringMap } from "../expiringMap.js";
import { labelsOf, plainName } from "../labels.js";
import {
  decodeDocument,
  decodeListed,
  encodeDocument,
  isListed,
  type DocumentId,
} from "../remoteIds.js";
import { missingScopes, PERMISSION_CHECK_SCOPE } from "../scopes.js";
import { parseLink } from "../sources.js";
import { writeRoute, type WriteName } from "../writeRoutes.js";
import { readWikiNode } from "../wikiNodes.js";

/** 能用在公司文档助手里的文档。 */
export interface EditableId extends DocumentId {
  type: keyof typeof KINDS;
}

const KINDS = { docx: "text", sheet: "sheet", bitable: "table" } as const satisfies Record<
  string,
  EditableKind
>;

const isEditable = (type: string): type is EditableId["type"] => Object.hasOwn(KINDS, type);

export function editableIdOf(remoteId: string): EditableId {
  const { type, token } = decodeDocument(remoteId);
  if (!isEditable(type)) throw new ConnectorError("document-unsupported");
  return { type, token };
}

export function editableKind({ remoteId }: ConnectorDocumentRef): EditableKind | null {
  try {
    const { type } = decodeListed(remoteId);
    return isEditable(type) ? KINDS[type] : null;
  } catch {
    return null;
  }
}

/** 知识库网址里的是节点编号，要联网才知道指向哪一篇，这里给 null。 */
export function recognizeDocument(url: string): { remoteId: string | null } | null {
  try {
    const { kind, token } = parseLink(url);
    return { remoteId: isListed(kind) ? encodeDocument({ type: kind, token }) : null };
  } catch (error) {
    if (error instanceof ConnectorError) return null;
    throw error;
  }
}

/** 同一篇的复制、下载限制在这段时间里只问一次。 */
const ACCESS_KEPT_MS = 5 * 60_000;
const ACCESS_KEPT = 200;

export interface DocumentAccess {
  locate(url: string, scope: CallScope): Promise<EditableDocument>;
  inspect(id: EditableId, scope: CallScope): Promise<EditableDocument>;
  /** 所有者禁止复制或下载时抛 document-restricted。读正文之前都要问。 */
  assertReadable(id: EditableId, scope: CallScope): Promise<void>;
}

export function createDocumentAccess(
  api: FeishuApi,
  closed: ReadonlySet<WriteName>,
  now: () => number,
): DocumentAccess {
  const restricted = createExpiringMap<string, boolean>({
    now,
    ttlMs: ACCESS_KEPT_MS,
    limit: ACCESS_KEPT,
  });

  /** 没有核对权限的那项授权，或平台答不上来时为 null。 */
  const ask = async (id: EditableId, action: Action, scope: CallScope) => {
    const { scopes } = await api.account(scope);
    return scopes.includes(PERMISSION_CHECK_SCOPE) ? isAllowed(api, id, action, scope) : null;
  };

  /** 多维表格开了高级权限后，复制和导出只开放给管理者，说明不了所有者的意思。 */
  const readRestriction = async (id: EditableId, advanced: boolean, scope: CallScope) => {
    const answers: Array<boolean | null> = advanced
      ? []
      : await Promise.all([ask(id, "copy", scope), ask(id, "export", scope)]);
    const answer = answers.includes(false);
    restricted.set(encodeDocument(id), answer);
    return answer;
  };

  const isAdvanced = async (id: EditableId, scope: CallScope) =>
    id.type === "bitable" && (await readBitableInfo(api, id.token, scope)).advanced;

  const inspect = async (id: EditableId, scope: CallScope): Promise<EditableDocument> => {
    const { title, url } = await readFactsOf(api, id, scope);
    const advanced = await isAdvanced(id, scope);
    const [noReading, edit, comment, { brand, scopes }] = await Promise.all([
      readRestriction(id, advanced, scope),
      ask(id, "edit", scope),
      id.type === "bitable" ? false : ask(id, "comment", scope),
      api.account(scope),
    ]);
    return {
      remoteId: encodeDocument(id),
      remoteType: id.type,
      kind: KINDS[id.type],
      title: plainName(title, labelsOf(brand).untitled),
      url: url ?? `https://${WEB_HOSTS[brand]}/${WEB_PATHS[id.type]}/${id.token}`,
      // 高级权限按角色给，平台说没有编辑权限也可能能改其中几张表。
      canEdit: advanced && edit === false ? "unknown" : accessOf(edit),
      canComment: accessOf(comment),
      ...(noReading ? { restricted: true as const } : {}),
      abilities: abilitiesOf(id.type, scopes, closed),
    };
  };

  return {
    async locate(link, scope) {
      const { kind, token, url } = parseLink(link);
      if (kind === "space" || kind === "folder") throw new ConnectorError("link-unsupported");
      const target = kind === "wiki" ? await readWikiNode(api, token, scope) : null;
      const type = target?.type ?? kind;
      if (!isEditable(type)) throw new ConnectorError("document-unsupported");
      const document = await inspect({ type, token: target?.documentToken ?? token }, scope);
      return { ...document, url: webUrl(url) ?? document.url };
    },
    inspect,
    async assertReadable(id, scope) {
      const answer =
        restricted.get(encodeDocument(id)) ??
        (await readRestriction(id, await isAdvanced(id, scope), scope));
      if (answer) throw new ConnectorError("document-restricted");
    },
  };
}

type Action = Parameters<typeof isAllowed>[2];

const WEB_HOSTS = { feishu: "www.feishu.cn", lark: "www.larksuite.com" } as const;
const WEB_PATHS = { docx: "docx", sheet: "sheets", bitable: "base" } as const;

function accessOf(allowed: boolean | null): EditAccess {
  if (allowed === null) return "unknown";
  return allowed ? "yes" : "no";
}

/** 每个动作要用到的写请求。飞书没有给表格按列排序的接口。 */
const ACTIONS: Record<EditableId["type"], ReadonlyArray<readonly [EditAction, WriteName]>> = {
  docx: [
    ["set-text", "docx-update"],
    ["insert-text", "docx-insert"],
    ["remove", "docx-delete"],
    ["reply", "comment-reply"],
    ["resolve", "comment-resolve"],
  ],
  sheet: [
    ["set-values", "sheet-values"],
    ["add-rows", "sheet-append"],
    ["remove", "sheet-delete-rows"],
    ["add-view", "filter-view-create"],
    ["reply", "comment-reply"],
    ["resolve", "comment-resolve"],
  ],
  bitable: [
    ["set-values", "records-update"],
    ["add-rows", "records-create"],
    ["remove", "records-delete"],
    ["add-view", "view-create"],
  ],
};

function abilitiesOf(
  type: EditableId["type"],
  scopes: readonly string[],
  closed: ReadonlySet<WriteName>,
): EditAbilities {
  /** 整项都还没有授权时不去掉，不然出不了计划。 */
  const usable = (write: WriteName) => {
    if (closed.has(write)) return false;
    const { grant, scope } = writeRoute(write);
    return scopes.includes(scope) || missingScopes(grant, scopes).length > 0;
  };
  const actions = ACTIONS[type].flatMap(([action, write]) => (usable(write) ? [action] : []));
  // 版本只是一份只读的副本，没有整篇退回的接口；平台没有说保留多久。
  const version = { restorable: false, keptDays: null };
  return {
    actions,
    version: type !== "bitable" && usable("version-save") ? version : null,
    comments: type === "bitable" ? null : { by: "document", needsGrant: true },
    ...(type === "sheet" ? { addRowsAbove: true } : {}),
  };
}
