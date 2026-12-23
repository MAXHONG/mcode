import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import type { RequestPriority } from "#src/connectors/driverKit.js";
import { FeishuApiError, isTransient } from "./apiErrors.js";
import { requestData, requestFile, type ApiRequest, type ApiTarget } from "./apiRequest.js";
import type { FeishuDriverOptions } from "./contract.js";
import { deliver } from "./delivery.js";
import { originsOf, type FeishuBrand } from "./endpoints.js";
import type { Fields } from "./payload.js";
import { createRoutePacers, grantOfRoute, type FeishuRoute } from "./routes.js";
import { grantState } from "./scopes.js";
import type { UserTokenSource } from "./userTokens.js";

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

/** 应用还没开通这项权限，可能在等管理员审核；登录时已经记下，不能改成“没有授权”。 */
const APP_LACKS_SCOPE = 99991672;

export function createFeishuApi(
  context: ConnectorSessionContext,
  options: FeishuDriverOptions,
  tokens: UserTokenSource,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): FeishuApi {
  const pacers = createRoutePacers();
  /** 平台说没有权限的接口；同一项授权的全部恢复之后，才报告它正常。 */
  const refused = new Set<FeishuRoute>();

  const noteRecovered = (route: FeishuRoute) => {
    if (!refused.delete(route)) return;
    const grant = grantOfRoute(route);
    const recovered = ![...refused].some((other) => grantOfRoute(other) === grant);
    if (grant && recovered) context.reportGrants([grantState(grant, "granted")]);
  };

  const call = async <T>(
    request: ApiRequest,
    { signal, priority }: CallScope,
    send: (target: ApiTarget) => Promise<T>,
  ): Promise<T> => {
    const { route } = request;
    const nextPause = retryPlan(priority, () => context.now());
    let rejected: string | undefined;
    for (;;) {
      const { app, tokens: user } = await tokens.current(signal, rejected);
      const target: ApiTarget = {
        fetch: context.fetch,
        now: () => context.now(),
        open: originsOf(app.brand, options).open,
        accessToken: user.accessToken,
      };
      try {
        const result = await pacers.run(route, priority, signal, () => send(target));
        noteRecovered(route);
        return result;
      } catch (error) {
        if (signal.aborted || !(error instanceof ConnectorError)) throw error;
        // 只换一次：新令牌也被拒绝，就不是过期的问题了。
        if (error.code === "signed-out" && rejected === undefined) {
          rejected = user.accessToken;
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
    const grant = grantOfRoute(route);
    const userRefused =
      error.code === "permission-missing" &&
      !(error instanceof FeishuApiError && error.platformCode === APP_LACKS_SCOPE);
    if (grant && userRefused) {
      refused.add(route);
      context.reportGrants([grantState(grant, "missing")]);
    }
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
