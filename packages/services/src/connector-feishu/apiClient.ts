import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import type { RequestPriority } from "#src/connectors/driverKit.js";
import { FeishuApiError, isTransient } from "./apiErrors.js";
import { requestData, requestFile, type ApiRequest, type ApiTarget } from "./apiRequest.js";
import type { FeishuDriverOptions } from "./contract.js";
import { deliver } from "./delivery.js";
import { originsOf, type FeishuBrand } from "./endpoints.js";
import type { GrantWatch } from "./grantWatch.js";
import type { Fields } from "./payload.js";
import { createRoutePacers, grantOfRoute, type FeishuRoute } from "./routes.js";
import type { SignedIn, UserTokenSource } from "./userTokens.js";

/** 一次操作里的所有请求共用：用户在等的优先，取消时一起停。 */
export interface CallScope {
  signal: AbortSignal;
  priority: RequestPriority;
}

export interface FeishuApi {
  data(request: ApiRequest, scope: CallScope): Promise<Fields>;
  file(request: ApiRequest, scope: CallScope, maxBytes: number): Promise<Uint8Array>;
  /** 发出去就收不回来的请求。确定没有发出时抛错，不知道有没有发出时返回 null。 */
  deliver(request: ApiRequest, scope: CallScope): Promise<Fields | null>;
  /** 账号属于哪一套服务、本人同意了哪些权限。 */
  account(scope: CallScope): Promise<{ brand: FeishuBrand; scopes: readonly string[] }>;
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/** 后台可以慢慢等平台恢复；用户正在等的只等一小会儿，再久就交给界面说明。 */
const PATIENCE = {
  background: { limited: 5, transient: 3, longestMs: 65_000 },
  interactive: { limited: 2, transient: 2, longestMs: 5_000 },
} as const;
const BACKOFF_MS = 1_000;
const RATE_LIMIT_RETRY_MS = 60_000;

export function createFeishuApi(
  context: ConnectorSessionContext,
  options: FeishuDriverOptions,
  tokens: UserTokenSource,
  grants: GrantWatch,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): FeishuApi {
  const pacers = createRoutePacers();

  const call = async <T>(
    request: ApiRequest,
    { signal, priority }: CallScope,
    send: (target: ApiTarget) => Promise<T>,
  ): Promise<T> => {
    const { route } = request;
    const nextPause = retryPlan(priority, () => context.now());
    let rejected: string | undefined;
    for (;;) {
      const user = await tokens.current(signal, rejected);
      const target = targetOf(context, options, user);
      try {
        const result = await pacers.run(route, priority, signal, () => send(target));
        grants.recovered(route);
        return result;
      } catch (error) {
        if (signal.aborted || !(error instanceof ConnectorError)) throw error;
        // 只换一次：新令牌也被拒绝，就不是过期的问题了。
        if (error.code === "signed-out" && rejected === undefined) {
          rejected = user.tokens.accessToken;
          continue;
        }
        const pause = nextPause(error);
        if (pause === null) throw giveUp(route, error);
        await wait(pause, signal);
      }
    }
  };

  const giveUp = (route: FeishuRoute, error: ConnectorError): ConnectorError => {
    context.logger.warn("feishu request failed", {
      route,
      code: error.code,
      ...(error instanceof FeishuApiError ? { platformCode: error.platformCode } : {}),
      ...(error.traceId ? { traceId: error.traceId } : {}),
    });
    grants.refused(route, grantOfRoute(route), error);
    if (error.code === "rate-limited" && error.retryAt === undefined) {
      const retryAt = context.now() + RATE_LIMIT_RETRY_MS;
      return new ConnectorError("rate-limited", { traceId: error.traceId, retryAt });
    }
    return error;
  };

  return {
    data: (request, scope) =>
      call(request, scope, (target) => requestData(target, request, scope.signal)),
    file: (request, scope, maxBytes) =>
      call(request, scope, (target) =>
        requestFile(target, request, scope.signal, { timeoutMs: DOWNLOAD_TIMEOUT_MS, maxBytes }),
      ),
    deliver: (request, scope) =>
      call(request, scope, (target) => deliver(target, request, scope.signal, wait)),
    async account({ signal }) {
      const { app, tokens: user } = await tokens.current(signal);
      return { brand: app.brand, scopes: user.scopes };
    },
  };
}

export function targetOf(
  context: Pick<ConnectorSessionContext, "fetch" | "now">,
  options: FeishuDriverOptions,
  { app, tokens: user }: SignedIn,
): ApiTarget {
  return {
    fetch: context.fetch,
    now: () => context.now(),
    open: originsOf(app.brand, options).open,
    accessToken: user.accessToken,
  };
}

/** 失败后要等多久再试；不该再试时给出 null。 */
function retryPlan(
  priority: RequestPriority,
  now: () => number,
): (error: ConnectorError) => number | null {
  const patience = PATIENCE[priority];
  let limited = 0;
  let failed = 0;
  return (error) => {
    if (error.code === "rate-limited") {
      const asked = error.retryAt === undefined ? BACKOFF_MS * 2 ** limited : error.retryAt - now();
      // 错开一点，免得同时被拦下的请求又一起发出去。
      const pause = Math.max(0, asked) + Math.random() * BACKOFF_MS;
      return ++limited < patience.limited && pause <= patience.longestMs ? pause : null;
    }
    return isTransient(error) && ++failed < patience.transient ? BACKOFF_MS * 2 ** failed : null;
  };
}
