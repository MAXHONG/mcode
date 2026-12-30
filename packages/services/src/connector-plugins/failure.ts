import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

/** 可以写进日志的部分。message 里可能有本机路径。 */
export function failureFields(error: unknown): Record<string, string> {
  const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
  return { name: error instanceof Error ? error.name : typeof error, ...(code ? { code } : {}) };
}

/** 对外只有 ConnectorError。 */
export function toConnectorError(
  error: unknown,
  operation: string,
  logger: ServiceLogger,
): ConnectorError {
  if (error instanceof ConnectorError) return error;
  logger.error(undefined, "connector plugin operation failed", {
    operation,
    ...failureFields(error),
  });
  return new ConnectorError("internal");
}
