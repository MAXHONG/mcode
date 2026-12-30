import type { WireErrorData } from "@mcode/shared/connector-protocol";
import type { ConnectorIssueCode } from "@mcode/shared/connectors";

export type ConnectorErrorCode = ConnectorIssueCode;

/**
 * 连接器唯一应该抛出的错误。Mcode 按 code 显示说明；平台返回的原文不要放进来。
 * cause 只在本进程里有用，不会发给 Mcode。
 */
export class ConnectorError extends Error {
  /**
   * 只放短码、数字等不含公司内容的补充信息。permission-missing 写缺的那一项授权在清单 grants 里的 id，
   * Mcode 才能给出授权按钮；平台自己的权限名没有用。
   */
  readonly detail?: string;
  /** 平台追踪号，找平台排查时用。 */
  readonly traceId?: string;
  /** 毫秒时间戳：平台说要等到什么时候。 */
  readonly retryAt?: number;

  constructor(
    readonly code: ConnectorErrorCode,
    extra: { detail?: string; traceId?: string; retryAt?: number; cause?: unknown } = {},
  ) {
    super(code, { cause: extra.cause });
    this.name = "ConnectorError";
    this.detail = extra.detail;
    this.traceId = extra.traceId;
    this.retryAt = extra.retryAt;
  }

  toWire(): WireErrorData {
    return {
      code: this.code,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.traceId ? { traceId: this.traceId } : {}),
      ...(this.retryAt ? { retryAt: this.retryAt } : {}),
    };
  }
}
