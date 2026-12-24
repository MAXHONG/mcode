import { ConnectorError, LibraryError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

/** 对外只有 ConnectorError 和 LibraryError；内部异常只记名称和错误码，message 里可能有路径或正文。 */
export function toPublicError(
  error: unknown,
  operation: string,
  logger: ServiceLogger,
): ConnectorError | LibraryError {
  if (error instanceof ConnectorError || error instanceof LibraryError) return error;
  logger.error(undefined, "document assistant operation failed", {
    operation,
    ...failureFields(error),
  });
  return new ConnectorError("internal");
}

/** 可以写进日志的部分。 */
export function failureFields(error: unknown): Record<string, string> {
  const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
  const traceId = error instanceof ConnectorError ? error.traceId : undefined;
  return {
    name: error instanceof Error ? error.name : typeof error,
    ...(code ? { code } : {}),
    ...(traceId ? { traceId } : {}),
  };
}
