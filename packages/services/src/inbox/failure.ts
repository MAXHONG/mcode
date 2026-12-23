import { ConnectorError, InboxError, type InboxIssue } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

/** 对外只有 InboxError 和 ConnectorError；内部异常只记名称和错误码，message 里可能有路径或正文。 */
export function toPublicError(
  error: unknown,
  operation: string,
  logger: ServiceLogger,
): InboxError | ConnectorError {
  if (error instanceof InboxError || error instanceof ConnectorError) return error;
  logger.error(undefined, "inbox operation failed", { operation, ...failureFields(error) });
  return new InboxError("internal");
}

/** 存进库里、给界面看的原因。 */
export function issueOf(error: unknown): InboxIssue {
  if (error instanceof ConnectorError) return { code: "connector", connector: error.toIssue() };
  return { code: error instanceof InboxError ? error.code : "internal" };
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
