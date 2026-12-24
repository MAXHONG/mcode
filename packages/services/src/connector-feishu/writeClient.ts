import { ConnectorError, type ConnectorIssue } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import { untilAborted } from "#src/connectors/driverKit.js";
import { targetOf } from "./apiClient.js";
import { FeishuApiError } from "./apiErrors.js";
import type { FeishuDriverOptions } from "./contract.js";
import { NotSent, requestOnce } from "./delivery.js";
import type { GrantWatch } from "./grantWatch.js";
import type { Fields } from "./payload.js";
import { isRequiredScope } from "./scopes.js";
import type { UserTokenSource } from "./userTokens.js";
import {
  PACES,
  writeRequest,
  writeRoute,
  type WriteContent,
  type WriteName,
} from "./writeRoutes.js";

export interface WriteOrder {
  write: WriteName;
  /** 文档的 token。 */
  document: string;
  /** 再读一遍目标，已经不是原样时抛 conflict；返回要发的内容。 */
  ready(): Promise<WriteContent>;
  /** 发出前最后问一次。 */
  permitted(): Promise<boolean>;
}

export type WriteOutcome =
  | { state: "applied"; data: Fields }
  | { state: "refused"; issue: ConnectorIssue }
  | { state: "unknown" }
  | { state: "not-permitted" };

/** 改平台内容的唯一出口：先排队，再读，再问，然后只发一次。抛错都表示没有写进去。 */
export interface FeishuWriter {
  send(order: WriteOrder, signal: AbortSignal): Promise<WriteOutcome>;
  /** 这次会话里发现平台没有开放给应用的写请求，见 WriteRoute.disputed。 */
  closed: ReadonlySet<WriteName>;
}

/** 平台没有说要等多久时。 */
const BUSY_RETRY_MS = 10_000;
/** 平台忙，这一次没有做，稍后可以再来：多维表格正在被别人写或复制，电子表格正忙。 */
const BUSY: ReadonlySet<number> = new Set([1254036, 1254291, 90235]);
/** 平台说同样的请求刚提交过：前一次做没做说不清。 */
const REPEATED: ReadonlySet<number> = new Set([1254608, 1255006]);

export function createFeishuWriter(
  context: ConnectorSessionContext,
  options: FeishuDriverOptions,
  tokens: UserTokenSource,
  grants: GrantWatch,
): FeishuWriter {
  const closed = new Set<WriteName>();
  const lanes = new Map<keyof typeof PACES, SendLane>();
  const laneOf = (write: WriteName): SendLane | null => {
    const { pace } = writeRoute(write);
    if (!pace) return null;
    const lane = lanes.get(pace) ?? new SendLane(PACES[pace]);
    lanes.set(pace, lane);
    return lane;
  };

  /** 令牌过期被拒收时给出那个令牌，由调用方换一个新的从头再来。 */
  const attempt = async (
    { write, document, ready, permitted }: WriteOrder,
    signal: AbortSignal,
    rejected: string | undefined,
    markSent: () => void,
  ): Promise<WriteOutcome | { state: "token-rejected"; token: string }> => {
    const { scope, grant, disputed } = writeRoute(write);
    const { scopes } = (await tokens.current(signal, rejected)).tokens;
    if (!scopes.includes(scope)) throw new ConnectorError("permission-missing");
    const content = writeRequest(write, document, await ready());
    // 读的时候可能刚换过令牌。
    const user = await tokens.current(signal, rejected);
    if (!(await permitted())) return { state: "not-permitted" };
    signal.throwIfAborted();
    markSent();
    try {
      const data = await requestOnce(targetOf(context, options, user), content, signal);
      grants.recovered(write);
      return { state: "applied", data };
    } catch (error) {
      if (signal.aborted) return { state: "unknown" };
      if (error instanceof NotSent) throw error;
      const issue = refusalOf(error, context.now());
      context.logger.warn("feishu write failed", {
        write,
        state: issue ? "refused" : "unknown",
        ...(error instanceof ConnectorError ? { code: error.code, traceId: error.traceId } : {}),
        ...(error instanceof FeishuApiError ? { platformCode: error.platformCode } : {}),
      });
      if (!issue) return { state: "unknown" };
      if (issue.code === "signed-out" && rejected === undefined)
        return { state: "token-rejected", token: user.tokens.accessToken };
      if (
        disputed &&
        issue.code === "permission-missing" &&
        !issue.detail?.split(" ").includes(scope)
      ) {
        // 不报告成没有授权。重新出一次计划，这几处就会以 by-hand 跳过，别的照常做。
        closed.add(write);
        throw new ConnectorError("conflict", { traceId: issue.traceId });
      }
      const reported = isRequiredScope(grant, scope) ? grant : null;
      grants.refused(write, reported, error as ConnectorError);
      return { state: "refused", issue };
    }
  };

  return {
    closed,
    async send(order, signal) {
      let rejected: string | undefined;
      for (;;) {
        const lane = laneOf(order.write);
        const leave = (await lane?.enter(signal)) ?? (() => undefined);
        let sent = false;
        try {
          const outcome = await attempt(order, signal, rejected, () => {
            sent = true;
            lane?.leaveLater(leave);
          });
          if (outcome.state !== "token-rejected") return outcome;
          rejected = outcome.token;
        } finally {
          if (!sent) leave();
        }
      }
    },
  };
}

/**
 * 平台明确说没有做时给出原因，说不准时为 null：断线、超时、网关故障、读不懂的返回，以及平台自己出错
 * （可能已经写进去一部分）。
 */
function refusalOf(error: unknown, now: number): ConnectorIssue | null {
  if (!(error instanceof FeishuApiError)) return null;
  const { platformCode, code, traceId, detail, retryAt } = error;
  const issue = { code, ...(traceId ? { traceId } : {}), ...(detail ? { detail } : {}) };
  if (code === "rate-limited" || BUSY.has(platformCode)) {
    return { ...issue, code: "rate-limited", retryAt: retryAt ?? now + BUSY_RETRY_MS };
  }
  if (platformCode === 0 || error.transient || REPEATED.has(platformCode)) return null;
  return { ...issue, ...(retryAt === undefined ? {} : { retryAt }) };
}

/** 一次只让一个请求从“再读一遍”走到“发出”，发出之后隔一会儿再放下一个；不等平台返回。 */
class SendLane {
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly gapMs: number) {}

  async enter(signal: AbortSignal): Promise<() => void> {
    const ahead = this.last;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.last = ahead.then(() => promise);
    try {
      await untilAborted(ahead, signal);
    } catch (error) {
      resolve();
      throw error;
    }
    return resolve;
  }

  leaveLater(leave: () => void): void {
    setTimeout(leave, this.gapMs);
  }
}
