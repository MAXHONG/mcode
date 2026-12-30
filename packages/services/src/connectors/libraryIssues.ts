import {
  ConnectorError,
  type ConnectorIssue,
  type ConnectorIssueCode,
  LibraryError,
  type LibraryIssue,
  type LibraryIssueCode,
} from "@mcode/shared";
import type { RemoteAccountState } from "#src/library/remote.js";
import { type AccountRow, BUDGET_DETAIL, currentIssue } from "./accountStore.js";

/**
 * 连接的错误码和资料库的错误码只在这里互相转换。资料库据此区分“来源暂时不可用”和
 * “这篇文档读不了”，两类的处理完全不同。
 */
const LIBRARY_CODE: Record<ConnectorIssueCode, LibraryIssueCode> = {
  // 凭证读不出来时同样没法代表用户去读，对文档来说和没登录一样。
  "signed-out": "source-signed-out",
  "credential-unavailable": "source-signed-out",
  // 账号已经移除，文档还留着。
  "not-found": "source-signed-out",
  offline: "source-offline",
  // 平台有回应，只是这一篇没给出来。当成断网会让整个账号停下，后面的文档永远轮不到。
  "platform-failed": "open-failed",
  // 连接器在这一篇上出错，别的多半还能读；反复出错时它会被停下，那时才算整个账号的问题。
  "connector-failed": "open-failed",
  "rate-limited": "source-rate-limited",
  "quota-exceeded": "source-quota-exceeded",
  // 缺的是账号的授权，不是这一篇的权限：用户补了授权就能读。
  "permission-missing": "source-not-authorized",
  "blocked-by-admin": "source-not-authorized",
  "document-forbidden": "source-forbidden",
  "document-restricted": "source-restricted",
  "document-removed": "source-removed",
  "source-not-found": "source-removed",
  // 只会出现在来源上，和单篇文档无关。
  "source-incomplete": "file-too-large",
  "document-unsupported": "source-unsupported",
  "link-unsupported": "source-unsupported",
  "document-too-large": "file-too-large",
  busy: "busy",
  conflict: "conflict",
  interrupted: "interrupted",
  "invalid-request": "invalid-request",
  "platform-changed": "internal",
  "login-denied": "internal",
  "login-expired": "internal",
  "login-failed": "internal",
  "login-address-mismatch": "internal",
  "account-mismatch": "internal",
  "app-unavailable": "internal",
  "tool-unavailable": "internal",
  "connector-disabled": "source-disabled",
  // 只有发消息才会遇到。
  "message-refused": "internal",
  internal: "internal",
};

/**
 * 缺授权时带上缺的是哪一项，文档旁边才能直接补它。grants 是这个连接器声明过的几项：不在里面的（例如平台自己的
 * 权限名）用户补不了，不带，也就不会说成“点一下就能授权”。
 */
export function toLibraryError(error: ConnectorError, grants: readonly string[]): LibraryError {
  const isKnown = error.code === "permission-missing" && grants.includes(error.detail ?? "");
  return new LibraryError(LIBRARY_CODE[error.code], isKnown ? error.detail : undefined);
}

/** 插件带来的连接器自己的问题。 */
const CONNECTOR_FAULTS: ReadonlySet<ConnectorIssueCode> = new Set([
  "connector-failed",
  "connector-disabled",
]);

/**
 * 来源没列完的原因存在资料库里；detail 带上原来的错误码，显示时能还原。界面按 detail 换说法的
 * 一起留着，否则同一个问题在账号和来源上会说成两种：到了用户自己设的上限，和连接器是怎么出错的。
 */
export function toSourceIssue({ code, detail }: ConnectorError): LibraryIssue {
  const kept = detail && (detail === BUDGET_DETAIL || CONNECTOR_FAULTS.has(code));
  return { code: LIBRARY_CODE[code], detail: kept ? `${code}:${detail}` : code };
}

/** disabled：整个连接器停用了，由账号说明；以前出错留下的原因不再显示，两边会互相矛盾。 */
export function fromSourceIssue(
  issue: LibraryIssue | null,
  disabled: boolean,
): ConnectorIssue | null {
  if (!issue) return null;
  const [code = "", detail] = (issue.detail ?? "").split(":");
  if (!Object.hasOwn(LIBRARY_CODE, code)) return { code: "internal" };
  const known = code as ConnectorIssueCode;
  if (disabled && CONNECTOR_FAULTS.has(known)) return null;
  return { code: known, ...(detail ? { detail } : {}) };
}

/** 资料库需要知道的账号状态：能不能读正文，不能的话大概什么时候再试。 */
export function libraryAccountState(
  row: AccountRow,
  disabled: boolean,
  now: number,
): { state: RemoteAccountState; retryAt?: number } {
  if (row.state !== "signed-in") return { state: "signed-out" };
  if (disabled) return { state: "disabled" };
  const issue = currentIssue(row, now);
  switch (issue?.code) {
    case "credential-unavailable":
      return { state: "signed-out" };
    case "connector-disabled":
      return { state: "disabled", ...(issue.retryAt ? { retryAt: issue.retryAt } : {}) };
    case "offline":
      return { state: "offline", ...(row.next_sync_at ? { retryAt: row.next_sync_at } : {}) };
    case "rate-limited":
    case "quota-exceeded":
      // 到了用户给后台同步设的上限时，打开原文和回答问题不受影响。
      if (issue.detail === BUDGET_DETAIL) return { state: "ready" };
      return { state: "limited", ...(issue.retryAt ? { retryAt: issue.retryAt } : {}) };
    default:
      return { state: "ready" };
  }
}
