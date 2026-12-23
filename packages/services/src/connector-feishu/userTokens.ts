import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import { FeishuApiError, isTransient } from "./apiErrors.js";
import type { FeishuDriverOptions } from "./contract.js";
import { readSecrets, type AppCredentials, type UserTokens } from "./credentials.js";
import { originsOf } from "./endpoints.js";
import { refreshTokens } from "./oauthClient.js";
import { documentsGrant, missingRequiredScopes } from "./scopes.js";

/** 提前这么久换新，避免请求发到一半令牌到期。 */
const REFRESH_AHEAD_MS = 5 * 60_000;
const REFRESH_ATTEMPTS = 2;
const REFRESH_RETRY_MS = 1_000;

export interface SignedIn {
  app: AppCredentials;
  tokens: UserTokens;
}

export interface UserTokenSource {
  /** 当前可用的令牌；rejected 是刚被平台拒绝的那一个，传入时换一个新的。 */
  current(signal: AbortSignal, rejected?: string): Promise<SignedIn>;
  /** 等正在进行的刷新落盘。 */
  settle(): Promise<void>;
}

/**
 * 访问令牌的唯一来源。刷新令牌只能用一次，因此刷新一定在凭证锁里进行，先看别的进程有没有
 * 换过；请求一旦发出就等到落盘，单次调用取消只是不再等它。
 */
export function createUserTokens(
  context: ConnectorSessionContext,
  options: FeishuDriverOptions,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): UserTokenSource {
  let refreshing: Promise<SignedIn> | null = null;

  const isFresh = (tokens: UserTokens) =>
    tokens.accessExpiresAt - context.now() > (tokens.refreshToken ? REFRESH_AHEAD_MS : 0);

  const usable = (tokens: UserTokens, rejected: string | undefined) =>
    rejected === undefined ? isFresh(tokens) : tokens.accessToken !== rejected;

  const requestNew = async (app: AppCredentials, tokens: UserTokens, refreshToken: string) => {
    const { accounts } = originsOf(app.brand, options);
    for (let attempt = 1; ; attempt++) {
      try {
        const sent = { refreshToken, scopes: tokens.scopes };
        return await refreshTokens(context, accounts, app, sent, context.signal);
      } catch (error) {
        if (!isTransient(error) || attempt === REFRESH_ATTEMPTS) throw error;
        await wait(REFRESH_RETRY_MS * attempt, context.signal);
      }
    }
  };

  const refresh = async (rejected: string | undefined): Promise<SignedIn> => {
    const saved = await context.secrets.update(async (stored) => {
      const { app, tokens } = readSecrets(stored);
      if (!app || !tokens || usable(tokens, rejected)) return stored;
      if (!tokens.refreshToken) return { ...stored, tokens: null };
      try {
        const next = await requestNew(app, tokens, tokens.refreshToken);
        reportScopes(tokens.scopes, next.scopes);
        return { ...stored, tokens: next };
      } catch (error) {
        // 平台明确说授权失效了，才清掉令牌；断网和平台故障都保留。应用留着，重新登录时接着用。
        if (error instanceof FeishuApiError && error.code === "signed-out") {
          context.logger.warn("feishu authorization ended", { code: error.platformCode });
          return { ...stored, tokens: null };
        }
        throw error;
      }
    });
    return signedIn(readSecrets(saved));
  };

  const reportScopes = (before: readonly string[], after: readonly string[]) => {
    const complete = missingRequiredScopes(after).length === 0;
    if (complete !== (missingRequiredScopes(before).length === 0)) {
      context.reportGrants([documentsGrant(complete ? "granted" : "missing")]);
    }
  };

  return {
    async current(signal, rejected) {
      signal.throwIfAborted();
      const now = signedIn(readSecrets(await context.secrets.read()));
      if (usable(now.tokens, rejected)) return now;
      refreshing ??= refresh(rejected).finally(() => {
        refreshing = null;
      });
      try {
        return await untilAborted(refreshing, signal);
      } catch (error) {
        const ended = !(error instanceof ConnectorError) || error.code === "signed-out";
        // 提前刷新没成功，旧令牌还没真正到期，这一次先用它。
        const alive = rejected === undefined && now.tokens.accessExpiresAt > context.now();
        if (ended || !alive || signal.aborted) throw error;
        return now;
      }
    },
    async settle() {
      await refreshing?.catch(() => undefined);
    },
  };
}

function signedIn({ app, tokens }: ReturnType<typeof readSecrets>): SignedIn {
  if (!app || !tokens) throw new ConnectorError("signed-out");
  return { app, tokens };
}

/** 只是不再等：promise 自己会继续做完。 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}
