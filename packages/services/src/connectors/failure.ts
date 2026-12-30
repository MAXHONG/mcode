import { ConnectorError, LibraryError, type LibraryIssueCode } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ConnectorLogger } from "./driver.js";

/** 资料库一侧的失败换成连接的错误码；其余都是内部问题。 */
const CODE_BY_LIBRARY_ISSUE: Partial<Record<LibraryIssueCode, ConnectorError["code"]>> = {
  "not-found": "not-found",
  conflict: "conflict",
  busy: "busy",
  interrupted: "interrupted",
};

/** 换一个来源、换一个接口也一样的问题，整个账号的这一轮停下来等。 */
export const ACCOUNT_ISSUES: ReadonlySet<ConnectorError["code"]> = new Set([
  "signed-out",
  "offline",
  "rate-limited",
  "quota-exceeded",
  "credential-unavailable",
  "connector-disabled",
  "interrupted",
  "internal",
]);

/** 对外只有 ConnectorError；内部异常只记名称和错误码，message 里可能有路径或平台返回的内容。 */
export function toConnectorError(
  error: unknown,
  operation: string,
  logger: ServiceLogger,
): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const code = error instanceof LibraryError ? CODE_BY_LIBRARY_ISSUE[error.code] : undefined;
  if (code) return new ConnectorError(code);
  logger.error(undefined, "connector operation failed", { operation, ...failureFields(error) });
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

/** 驱动写的日志都带上是哪个连接器、哪个账号。 */
export function driverLogger(
  logger: ServiceLogger,
  scope: { connector: string; account?: string },
): ConnectorLogger {
  return {
    info: (event, fields) => logger.info(undefined, event, { ...scope, ...fields }),
    warn: (event, fields) => logger.warn(undefined, event, { ...scope, ...fields }),
  };
}
