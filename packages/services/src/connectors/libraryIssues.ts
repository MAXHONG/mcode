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
  "rate-limited": "source-rate-limited",
  "quota-exceeded": "source-quota-exceeded",
  // 缺的是账号的授权，不是这一篇的权限：用户补了授权就能读。
  "permission-missing": "source-not-authorized",
  "blocked-by-admin": "source-not-authorized",
  "document-forbidden": "source-forbidden",
  "document-restricted": "source-restricted",
  "document-removed": "source-removed",
  "source-not-found": "source-removed",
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
  // 只有发消息才会遇到。
  "message-refused": "internal",
  internal: "internal",
};

export function toLibraryError(error: ConnectorError): LibraryError {
  // 带上缺的是哪一项授权，文档旁边才能直接补它。
  const detail = error.code === "permission-missing" ? error.detail : undefined;
  return new LibraryError(LIBRARY_CODE[error.code], detail);
}

/**
 * 来源没列完的原因存在资料库里；detail 带上原来的错误码，显示时能还原。
 * 到了用户自己设的上限要另外说明，界面不能写成平台的额度用完了。
 */
export function toSourceIssue(error: ConnectorError): LibraryIssue {
  const ownBudget = error.detail === BUDGET_DETAIL;
  const detail = ownBudget ? `${error.code}:${BUDGET_DETAIL}` : error.code;
  return { code: LIBRARY_CODE[error.code], detail };
}

export function fromSourceIssue(issue: LibraryIssue | null): ConnectorIssue | null {
  if (!issue) return null;
  const [code = "", detail] = (issue.detail ?? "").split(":");
  if (!Object.hasOwn(LIBRARY_CODE, code)) return { code: "internal" };
  return {
    code: code as ConnectorIssueCode,
    ...(detail === BUDGET_DETAIL ? { detail } : {}),
  };
}

/** 资料库需要知道的账号状态：能不能读正文，不能的话大概什么时候再试。 */
export function libraryAccountState(
  row: AccountRow,
  now: number,
): { state: RemoteAccountState; retryAt?: number } {
  if (row.state !== "signed-in") return { state: "signed-out" };
  const issue = currentIssue(row, now);
  switch (issue?.code) {
    case "credential-unavailable":
      return { state: "signed-out" };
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
