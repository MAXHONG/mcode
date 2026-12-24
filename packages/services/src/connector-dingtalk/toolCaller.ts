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
import type {
  DingtalkService,
  DingtalkTool,
  DingtalkWriteTool,
  GrantService,
  WriteService,
} from "./tools.js";
import { isClearRefusal, type WriteOutcome } from "./writeOutcome.js";

export type CallTool = <S extends GrantService>(
  service: S,
  tool: DingtalkTool<S>,
  args: JsonObject,
  options: CallOptions,
) => Promise<JsonObject>;

/**
 * 发一次写请求。抛 ConnectorError 表示确定没有发出；发出之后只返回结果，不抛错，也不重发。
 * permitted 在排完队、马上要发出时才调用。
 */
export type WriteTool = <S extends WriteService>(
  service: S,
  tool: DingtalkWriteTool<S>,
  args: JsonObject,
  permitted: () => Promise<boolean>,
  signal: AbortSignal,
) => Promise<WriteOutcome>;

/** 钉钉没有公布限流数字，先按一次一个、每秒最多 3 次；这是推断值。 */
export const DINGTALK_PACE = { concurrency: 1, intervalMs: 334 } as const;

/** 没有给出 Retry-After 时，从 10 秒开始翻倍，最多 5 分钟。 */
const THROTTLE_BASE_MS = 10_000;
const THROTTLE_MAX_MS = 5 * 60_000;
/** 平台一时忙时，一次比一次多等一会儿；还是忙就按限流放慢。 */
const BUSY_WAITS_MS = [1_000, 2_000, 3_000];
/** 用户在等的请求最多等这么久就如实报限流；后台同步可以多等几轮。 */
const THROTTLE_PATIENCE_MS: Record<RequestPriority, number> = {
  interactive: 3_000,
  background: 90_000,
};

/** 带有这些参数的调用指向某一篇文档或某个知识库。 */
const TARGET_ARGUMENTS = ["nodeId", "folderId", "workspaceId", "baseId"] as const;

const RETRY_WAITS_MS: Record<
  Exclude<FailureKind, "throttled" | "busy" | "held">,
  readonly number[]
> = {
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
    private readonly context: Omit<ConnectorSessionContext, "accountId">,
    private readonly mcpOrigin: string,
    delay = realDelay,
  ) {
    this.delay = delay;
  }

  readonly call: CallTool = async (service, tool, args, options) => {
    const { access, client } = this.serviceOf(service);
    const signal = this.linked(options.signal);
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
        const facts = { service, tool, ms: Date.now() - startedAt, ...factsOf(error) };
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

  readonly write: WriteTool = async (service, tool, args, permitted, given) => {
    const signal = this.linked(given);
    const startedAt = Date.now();
    const finish = (outcome: WriteOutcome, failure?: ToolFailure): WriteOutcome => {
      this.context.logger.info("dingtalk-write", {
        service,
        tool,
        state: outcome.state,
        ms: Date.now() - startedAt,
        ...(failure ? factsOf(failure) : {}),
      });
      return outcome;
    };
    const { access, client } = this.serviceOf(service);
    let renewed = false;
    for (;;) {
      const gate = new WriteGate(permitted, signal);
      const { renewals } = access;
      try {
        await this.waitUntilAllowed("interactive", signal);
        const call = { priority: "interactive" as const, signal, beforeSend: gate.pass };
        const body = readToolResult(await client.writeTool(tool, args, call), true);
        this.strikes = 0;
        this.reportGrant(service, "granted");
        return finish({ state: "applied", body });
      } catch (error) {
        if (gate.state === "denied") return finish({ state: "not-permitted" });
        if (gate.state === "failed") throw gate.failure;
        const sent = gate.state === "sent";
        if (signal.aborted) {
          if (!sent) throw new ConnectorError("interrupted");
          return finish({ state: "unknown", receipt: null });
        }
        if (!(error instanceof ToolFailure)) throw error;
        if (error.kind === "held") continue;
        if (error.kind === "unauthorized" && !renewed) {
          renewed = true;
          const failure = await this.renewQuietly(access, renewals, signal);
          if (failure === null) continue;
          if (!sent) throw failure;
          if (signal.aborted) return finish({ state: "unknown", receipt: null }, error);
          return finish({ state: "refused", issue: failure.toIssue() }, error);
        }
        if (error.kind === "throttled" || error.kind === "busy")
          this.retryAfter(error, 0, "interactive");
        if (sent && !isClearRefusal(error))
          return finish({ state: "unknown", receipt: null }, error);
        const failure = await this.finalError(error, access).catch(connectorErrorOf);
        if (!sent) throw failure;
        return finish({ state: "refused", issue: failure.toIssue() }, error);
      }
    }
  };

  /**
   * 本人在通讯录里的资料。通讯录没有单独授权，借文档的令牌问一次；它不肯给不说明文档的登录失效，
   * 所以不走 call，也不报告授权状态。
   */
  async ownProfile(signal: AbortSignal): Promise<JsonObject> {
    const { access } = this.serviceOf("doc");
    const client = this.clientOf("contact", access);
    try {
      const call = { priority: "interactive" as const, signal: this.linked(signal) };
      return readToolResult(await client.callTool("get_current_user_profile", {}, call), false);
    } finally {
      await client.close();
    }
  }

  async close(): Promise<void> {
    this.closed.abort(new ConnectorError("interrupted"));
    await Promise.all([...this.services.values()].map(({ client }) => client.close()));
  }

  private linked(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.context.signal, this.closed.signal]);
  }

  /** 换不成时返回原因，不抛错：写请求可能已经发出过一次，要由调用方决定怎么说。 */
  private async renewQuietly(
    access: ServiceAccess,
    since: number,
    signal: AbortSignal,
  ): Promise<ConnectorError | null> {
    try {
      await untilAborted(access.renew(since), signal);
      return null;
    } catch (error) {
      return signal.aborted ? new ConnectorError("interrupted") : connectorErrorOf(error);
    }
  }

  /** 等多少毫秒再试；不再试时为 null。 */
  private retryAfter(
    failure: ToolFailure,
    attempt: number,
    priority: RequestPriority,
  ): number | null {
    if (failure.kind === "held") return 0;
    if (failure.kind !== "throttled" && failure.kind !== "busy")
      return RETRY_WAITS_MS[failure.kind][attempt] ?? null;
    const quietMs =
      failure.kind === "busy"
        ? (BUSY_WAITS_MS[this.strikes] ?? THROTTLE_BASE_MS)
        : this.throttledFor(failure.retryAfterMs);
    this.strikes++;
    this.quietUntil = this.context.now() + quietMs;
    // 真正的等待在 waitUntilAllowed 里，别的调用也要一起等。
    return quietMs > THROTTLE_PATIENCE_MS[priority] ? null : 0;
  }

  /** 第一次听平台的；接连被限流说明它给的时间不够，再按翻倍的来。 */
  private throttledFor(askedMs: number | undefined): number {
    const backoffMs = Math.min(THROTTLE_BASE_MS * 2 ** this.strikes, THROTTLE_MAX_MS);
    return askedMs !== undefined && this.strikes === 0
      ? askedMs
      : Math.max(askedMs ?? 0, backoffMs);
  }

  private async finalError(failure: ToolFailure, access: ServiceAccess): Promise<ConnectorError> {
    if (failure.kind === "throttled" || failure.kind === "busy")
      return this.throttled(failure.traceId);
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
    const access = new ServiceAccess(service, this.context, this.mcpOrigin, this.reportGrant);
    const opened = { access, client: this.clientOf(service, access) };
    this.services.set(service, opened);
    return opened;
  }

  private clientOf(service: DingtalkService, access: ServiceAccess): ToolClient {
    return new ToolClient({
      mcpOrigin: this.mcpOrigin,
      service,
      appVersion: this.context.appVersion,
      fetch: this.context.fetch,
      pacer: this.pacer,
      token: () => access.token(),
    });
  }

  /** 只在状态有变化时报告，不必每次调用都写一遍。 */
  private readonly reportGrant = (service: GrantService, state: GrantChange): void => {
    if (this.reported.get(service) === state) return;
    this.reported.set(service, state);
    this.context.reportGrants([{ id: service, state }]);
  };
}

/** 只放错误码和追踪号，不放平台的原文。 */
function factsOf(failure: ToolFailure): Record<string, string> {
  return {
    code: failure.code,
    ...(failure.platformCode ? { platformCode: failure.platformCode } : {}),
    ...(failure.traceId ? { traceId: failure.traceId } : {}),
  };
}

/** 账号这时退出了，读凭证也会抛错；写请求已经发出，不能再用抛错来说。 */
function connectorErrorOf(error: unknown): ConnectorError {
  return error instanceof ConnectorError ? error : new ConnectorError("internal");
}

/** 写请求发出前的最后一关，每次只放行一回：没有放行的确定没有发出，放行之后就只能去核对。 */
class WriteGate {
  state: "waiting" | "denied" | "failed" | "sent" = "waiting";
  failure: unknown = null;

  constructor(
    private readonly permitted: () => Promise<boolean>,
    private readonly signal: AbortSignal,
  ) {}

  readonly pass = async (): Promise<void> => {
    if (this.state !== "waiting") throw new ConnectorError("internal");
    let allowed: boolean;
    try {
      allowed = await this.permitted();
    } catch (error) {
      this.state = "failed";
      this.failure = error;
      throw error;
    }
    this.signal.throwIfAborted();
    if (!allowed) {
      this.state = "denied";
      throw new ConnectorError("interrupted");
    }
    this.state = "sent";
  };
}
