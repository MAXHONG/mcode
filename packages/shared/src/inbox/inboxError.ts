import type { InboxIssueCode } from "./contract.js";

const MESSAGE_PREFIX = "inbox:";

/** RPC 只稳定传递 message，因此只放错误码；界面据此本地化。连接器的失败直接抛 ConnectorError。 */
export class InboxError extends Error {
  constructor(readonly code: InboxIssueCode) {
    super(`${MESSAGE_PREFIX}${code}`);
    this.name = "InboxError";
  }
}

export function inboxErrorCode(error: unknown): InboxIssueCode | null {
  if (error instanceof InboxError) return error.code;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /inbox:([a-z-]+)/u.exec(message);
  return match ? (match[1] as InboxIssueCode) : null;
}
