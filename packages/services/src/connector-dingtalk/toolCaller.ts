import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "../connectors/driver.js";
import {
  createRequestPacer,
  delay as realDelay,
  type RequestPacer,
  type RequestPriority,
  untilAborted,
} from "../connectors/driverKit.js";
import type { DingtalkDriverOptions } from "./contract.js";
import { type FailureKind, ToolFailure } from "./failures.js";
import { type GrantChange, ServiceAccess } from "./serviceAccess.js";
import type { JsonObject } from "./shape.js";
import { type CallOptions, ToolClient } from "./toolClient.js";
import { readToolResult } from "./toolResult.js";
import type { DingtalkTool, GrantService } from "./tools.js";

export type CallTool = <S extends GrantService>(
  service: S,
  tool: DingtalkTool<S>,
  args: JsonObject,
  options: CallOptions,
) => Promise<JsonObject>;

/** 钉钉没有公布限流数字，先按一次一个、每秒最多 3 次；这是推断值。 */
export const DINGTALK_PACE = { concurrency: 1, intervalMs: 334 } as const;

/** 没有给出 Retry-After 时，从 10 秒开始翻倍，最多 5 分钟。 */
const THROTTLE_BASE_MS = 10_000;
const THROTTLE_MAX_MS = 5 * 60_000;
/** 用户在等的请求最多等这么久就如实报限流；后台同步可以多等几轮。 */
const THROTTLE_PATIENCE_MS: Record<RequestPriority, number> = {
  interactive: 3_000,
  background: 90_000,
};

/** 带有这些参数的调用指向某一篇文档或某个知识库。 */
const TARGET_ARGUMENTS = ["nodeId", "folderId", "workspaceId", "baseId"] as const;

const RETRY_WAITS_MS: Record<Exclude<FailureKind, "throttled" | "held">, readonly number[]> = {
  unauthorized: [0],
  "not-ready": [2_000, 5_000, 10_000],
  transient: [1_000, 3_000],
  final: [],
};

/** 一个账号调用钉钉工具的唯一出口：限速、限流后一起放慢、重试、令牌失效。 */
export class ToolCaller {
  private readonly pace = createRequestPacer(DINGTALK_PACE);
  /** 排队期间别的请求可能刚被限流，所以轮到时再看一次。 */
  private readonly pacer: RequestPacer = {
    run: (priority, signal, task) =>
      this.pace.run(priority, signal, async () => {
        if (this.quietUntil > this.context.now()) throw new ToolFailure("rate-limited", "held");
        return task();
      }),
  };
  private readonly services = new Map<
    GrantService,
    { access: ServiceAccess; client: ToolClient }
  >();
  private readonly closed = new AbortController();
  private readonly delay: NonNullable<DingtalkDriverOptions["delay"]>;
  private readonly reported = new Map<GrantService, GrantChange>();
  /** 被限流后，这个时刻之前谁都不再发请求。 */
  private quietUntil = 0;
  private strikes = 0;

  constructor(
    private readonly context: ConnectorSessionContext,
    private readonly mcpOrigin: string,
    delay = realDelay,
  ) {
    this.delay = delay;
  }

  readonly call: CallTool = async (service, tool, args, options) => {
    const { access, client } = this.serviceOf(service);
    const signal = AbortSignal.any([options.signal, this.context.signal, this.closed.signal]);
    const { priority } = options;
    const targeted = TARGET_ARGUMENTS.some((key) => key in args);
    const attempts = new Map<FailureKind, number>();
    for (;;) {
      await this.waitUntilAllowed(priority, signal);
      const startedAt = Date.now();
      const { renewals } = access;
      try {
        const body = readToolResult(
          await client.callTool(tool, args, { priority, signal }),
          targeted,
        );
        this.strikes = 0;
        this.reportGrant(service, "granted");
        return body;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ToolFailure)) throw error;
        const attempt = attempts.get(error.kind) ?? 0;
        attempts.set(error.kind, attempt + 1);
        const waitMs = this.retryAfter(error, attempt, priority);
        const facts = {
          service,
          tool,
          code: error.code,
          ms: Date.now() - startedAt,
          ...(error.platformCode ? { platformCode: error.platformCode } : {}),
          ...(error.traceId ? { traceId: error.traceId } : {}),
        };
        if (waitMs === null) {
          this.context.logger.warn("dingtalk-call-failed", facts);
          throw await this.finalError(error, access);
        }
        this.context.logger.info("dingtalk-call-retry", facts);
        if (error.kind === "unauthorized") await untilAborted(access.renew(renewals), signal);
        if (waitMs > 0) await this.delay(waitMs, signal);
      }
    }
  };

  async close(): Promise<void> {
    this.closed.abort(new ConnectorError("interrupted"));
    await Promise.all([...this.services.values()].map(({ client }) => client.close()));
  }

  /** 等多少毫秒再试；不再试时为 null。 */
  private retryAfter(
    failure: ToolFailure,
    attempt: number,
    priority: RequestPriority,
  ): number | null {
    if (failure.kind === "held") return 0;
    if (failure.kind !== "throttled") return RETRY_WAITS_MS[failure.kind][attempt] ?? null;
    const backoffMs = Math.min(THROTTLE_BASE_MS * 2 ** this.strikes, THROTTLE_MAX_MS);
    const askedMs = failure.retryAfterMs;
    // 第一次听平台的；接连被限流说明它给的时间不够，再按翻倍的来。
    const quietMs =
      askedMs !== undefined && this.strikes === 0 ? askedMs : Math.max(askedMs ?? 0, backoffMs);
    this.strikes++;
    this.quietUntil = this.context.now() + quietMs;
    // 真正的等待在 waitUntilAllowed 里，别的调用也要一起等。
    return quietMs > THROTTLE_PATIENCE_MS[priority] ? null : 0;
  }

  private async finalError(failure: ToolFailure, access: ServiceAccess): Promise<ConnectorError> {
    if (failure.kind === "throttled") return this.throttled(failure.traceId);
    return failure.kind === "unauthorized" ? access.reject() : failure;
  }

  private async waitUntilAllowed(priority: RequestPriority, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const until = this.quietUntil;
    const waitMs = until - this.context.now();
    if (waitMs <= 0) return;
    if (waitMs > THROTTLE_PATIENCE_MS[priority]) throw this.throttled();
    await this.delay(waitMs, signal);
    if (this.quietUntil === until) this.quietUntil = 0;
  }

  private throttled(traceId?: string): ConnectorError {
    return new ConnectorError("rate-limited", { retryAt: this.quietUntil, traceId });
  }

  private serviceOf(service: GrantService) {
    const existing = this.services.get(service);
    if (existing) return existing;
    const { context, mcpOrigin } = this;
    const access = new ServiceAccess(service, context, mcpOrigin, this.reportGrant);
    const client = new ToolClient({
      mcpOrigin,
      service,
      appVersion: context.appVersion,
      fetch: context.fetch,
      pacer: this.pacer,
      token: () => access.token(),
    });
    const opened = { access, client };
    this.services.set(service, opened);
    return opened;
  }

  /** 只在状态有变化时报告，不必每次调用都写一遍。 */
  private readonly reportGrant = (service: GrantService, state: GrantChange): void => {
    if (this.reported.get(service) === state) return;
    this.reported.set(service, state);
    this.context.reportGrants([{ id: service, state }]);
  };
}
