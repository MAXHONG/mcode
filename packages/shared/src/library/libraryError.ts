import type { LibraryIssueCode } from "./contract.js";

const MESSAGE_PREFIX = "library:";

/** RPC 只稳定传递 message，因此把错误码写进 message，界面据此本地化。 */
export class LibraryError extends Error {
  constructor(
    readonly code: LibraryIssueCode,
    readonly detail?: string,
  ) {
    super(detail ? `${MESSAGE_PREFIX}${code}:${detail}` : `${MESSAGE_PREFIX}${code}`);
    this.name = "LibraryError";
  }
}

export function libraryErrorCode(error: unknown): LibraryIssueCode | null {
  if (error instanceof LibraryError) return error.code;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /library:([a-z-]+)/u.exec(message);
  return match ? (match[1] as LibraryIssueCode) : null;
}
