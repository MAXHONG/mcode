import { LibraryError, type LibraryIssue } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

export function issueOf(error: LibraryError): LibraryIssue {
  return { code: error.code, ...(error.detail ? { detail: error.detail } : {}) };
}

/** 对外只有 LibraryError；内部异常只记名称和错误码，message 里可能有路径或正文。 */
export function toLibraryError(
  error: unknown,
  operation: string,
  logger: ServiceLogger,
): LibraryError {
  if (error instanceof LibraryError) return error;
  logger.error(undefined, "library operation failed", {
    operation,
    name: error instanceof Error ? error.name : typeof error,
    code: error instanceof Error && "code" in error ? String(error.code) : undefined,
  });
  return new LibraryError("internal");
}
