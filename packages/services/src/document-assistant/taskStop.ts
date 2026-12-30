import {
  type AssistantStop,
  ConnectorError,
  type ConnectorIssueCode,
  LibraryError,
} from "@mcode/shared";
import type { EditingAccountRef } from "#src/connectors/editing.js";

/** 停在两步之间，写明原因；已经做好的留着，可以接着做。 */
export class TaskStop extends Error {
  constructor(readonly stop: AssistantStop) {
    super(`document assistant stopped: ${stop.reason}`);
    this.name = "TaskStop";
  }
}

/** 任务已经不归自己做：什么都不再写，直接放手。 */
export class ClaimLost extends Error {
  constructor() {
    super("document assistant claim lost");
    this.name = "ClaimLost";
  }
}

/** 只和这一篇有关的问题：这一篇剩下的不做了，接着做别的。 */
export class DocumentFailed extends Error {
  constructor(readonly issue: ConnectorError) {
    super("document assistant document failed");
    this.name = "DocumentFailed";
  }
}

/** 账号、网络、额度的问题：做别的也一样不行，停下任务，处理好以后接着做。 */
const ACCOUNT_ISSUES: ReadonlySet<ConnectorIssueCode> = new Set([
  "signed-out",
  "offline",
  "rate-limited",
  "quota-exceeded",
  "permission-missing",
  "blocked-by-admin",
  "credential-unavailable",
  "tool-unavailable",
  "connector-failed",
  "connector-disabled",
  "interrupted",
]);

export const isAccountIssue = (code: ConnectorIssueCode) => ACCOUNT_ISSUES.has(code);

/** 只和这一篇有关的。 */
const DOCUMENT_ISSUES: ReadonlySet<ConnectorIssueCode> = new Set([
  "document-forbidden",
  "document-restricted",
  "document-removed",
  "document-unsupported",
  "document-too-large",
  "source-not-found",
  "link-unsupported",
  "not-found",
]);

export function isDocumentIssue(error: unknown): error is ConnectorError {
  return error instanceof ConnectorError && DOCUMENT_ISSUES.has(error.code);
}

/** document 是出错的那一篇的标题，不知道时为 null；还没有打开的要带上 account，界面才知道请谁登录、授权。 */
export function toTaskStop(
  error: ConnectorError | LibraryError,
  document: string | null,
  account?: EditingAccountRef,
): TaskStop {
  if (error instanceof ConnectorError)
    return new TaskStop({
      reason: "connector",
      issue: error.toIssue(),
      document,
      ...(account ? { account } : {}),
    });
  const isModelIssue = error.code.startsWith("model-") || error.code === "too-long";
  return new TaskStop({
    reason: "model",
    issue: { code: isModelIssue ? error.code : "model-failed" },
  });
}

/** 改文档的时候出的错：只和这一篇有关的换一篇接着做，账号、网络的停下任务。 */
export function toWriteFailure(error: unknown, document: string | null): unknown {
  if (isDocumentIssue(error)) return new DocumentFailed(error);
  return error instanceof ConnectorError ? toTaskStop(error, document) : error;
}
