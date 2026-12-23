import type { ConnectorIssue, ConnectorIssueCode } from "./contract.js";

const MESSAGE_PREFIX = "connectors:";

/** RPC 只稳定传递 message，因此把错误码写进 message，界面据此本地化。平台返回的原文不放进来。 */
export class ConnectorError extends Error {
  readonly detail?: string;
  readonly traceId?: string;
  readonly retryAt?: number;

  constructor(
    readonly code: ConnectorIssueCode,
    extra: Omit<ConnectorIssue, "code"> = {},
  ) {
    super(`${MESSAGE_PREFIX}${code}`);
    this.name = "ConnectorError";
    this.detail = extra.detail;
    this.traceId = extra.traceId;
    this.retryAt = extra.retryAt;
  }

  toIssue(): ConnectorIssue {
    return {
      code: this.code,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.traceId ? { traceId: this.traceId } : {}),
      ...(this.retryAt ? { retryAt: this.retryAt } : {}),
    };
  }
}

export function connectorErrorCode(error: unknown): ConnectorIssueCode | null {
  if (error instanceof ConnectorError) return error.code;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /connectors:([a-z-]+)/u.exec(message);
  return match ? (match[1] as ConnectorIssueCode) : null;
}
