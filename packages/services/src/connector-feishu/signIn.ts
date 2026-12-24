import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorContext,
  ConnectorIdentity,
  ConnectorPrompter,
  ConnectorSignInRequest,
  ConnectorSignInResult,
} from "#src/connectors/driver.js";
import { FeishuApiError, isTransient } from "./apiErrors.js";
import { requestData, type ApiRequest, type ApiTarget } from "./apiRequest.js";
import type { FeishuDriverOptions } from "./contract.js";
import { readSecrets, type AppCredentials } from "./credentials.js";
import { originsOf } from "./endpoints.js";
import { readGrantStates } from "./grantStates.js";
import {
  beginAuthorization,
  beginRegistration,
  isAppGone,
  pollAuthorization,
  pollRegistration,
  registrationUrl,
  type Authorization,
  type DeviceAnswer,
  type DeviceCode,
} from "./oauthClient.js";
import { optionalText } from "./payload.js";
import {
  GRANT_IDS,
  grantsIn,
  isGrantId,
  OFFLINE_SCOPE,
  requestedScopes,
  type GrantId,
} from "./scopes.js";
import {
  authorizeStep,
  createAppStep,
  extendAppStep,
  noRefreshNote,
  type StepText,
} from "./signInText.js";

const SLOW_DOWN_MS = 5_000;
const LONGEST_INTERVAL_MS = 60_000;
/** 授权的二维码只有几分钟有效，过期就换一个新的；创建应用那一步不能白做。 */
const AUTHORIZATION_CODES = 5;
const ATTEMPTS = 3;

interface SignInFlow {
  context: ConnectorContext;
  prompter: ConnectorPrompter;
  options: FeishuDriverOptions;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface GrantPlan {
  /** 用户这次勾选的。 */
  requested: readonly GrantId[];
  /** 加上以前已经授权的；要换一个应用时得全部重来。 */
  all: readonly GrantId[];
}

/**
 * 两次扫码：先创建只属于这个人的应用，再由本人授权。应用里已经有要用的权限时只要第二次；
 * 补授权时先给原来的应用增加权限，平台会保留以前授权过的。
 */
export async function signIn(
  flow: SignInFlow,
  request: ConnectorSignInRequest,
): Promise<ConnectorSignInResult> {
  const saved = readSecrets(request.current);
  const requested = request.grants.filter(isGrantId);
  const known = new Set([...requested, ...grantsIn(saved.tokens?.scopes ?? [])]);
  const plan = { requested, all: GRANT_IDS.filter((id) => known.has(id)) };
  const { app, authorization } = await connect(flow, saved.app, plan, request);
  flow.prompter.working();

  const { tokens, message } = authorization;
  const target: ApiTarget = {
    fetch: flow.context.fetch,
    now: () => flow.context.now(),
    open: originsOf(app.brand, flow.options).open,
    accessToken: tokens.accessToken,
  };
  const identity = await readIdentity(flow, target);
  const granted = { scopes: tokens.scopes, message };
  const grants = await readGrantStates(target, plan.all, granted, flow.context.signal);
  flow.context.logger.info("feishu signed in", {
    brand: app.brand,
    reusedApp: app.id === saved.app?.id,
    grants: grants.map(({ id, state }) => `${id}:${state}`).join(" "),
    refreshable: tokens.refreshToken !== null,
  });
  const notes = [message, tokens.refreshToken ? null : noRefreshNote(app)];
  return {
    identity,
    grants,
    secrets: { app, tokens },
    note: notes.filter(Boolean).join("\n") || null,
  };
}

interface Connected {
  app: AppCredentials;
  authorization: Authorization;
}

async function connect(
  flow: SignInFlow,
  saved: AppCredentials | null,
  plan: GrantPlan,
  { keep }: Pick<ConnectorSignInRequest, "keep">,
): Promise<Connected> {
  if (saved) {
    try {
      return await connectSaved(flow, saved, plan);
    } catch (error) {
      // 应用被删掉、密钥重置过，或者缺了权限：继续用它永远登录不上，只能重新创建。
      const lacksScope = error instanceof ConnectorError && error.code === "permission-missing";
      if (!isAppGone(error) && !lacksScope) throw error;
    }
  }
  const app = await register(flow, plan.all, null);
  // 第二步没做完也不用下次再建一个。
  await keep({ app });
  return { app, authorization: await authorize(flow, app, plan.all, true) };
}

async function connectSaved(
  flow: SignInFlow,
  saved: AppCredentials,
  { requested, all }: GrantPlan,
): Promise<Connected> {
  if (requestedScopes(requested).every((scope) => saved.scopes.includes(scope)))
    return { app: saved, authorization: await authorize(flow, saved, requested, false) };
  // 应用要是已经删掉了，用户打开确认页也加不上权限，所以先用一个不需要他参与的请求问清楚。
  await requestCode(flow, saved, [OFFLINE_SCOPE]);
  const app = await register(flow, requested, saved);
  // 确认页上换成了另一个应用：以前的授权不在它上面，要一起重来。
  const grants = app.id === saved.id ? requested : all;
  return { app, authorization: await authorize(flow, app, grants, true) };
}

/** 新建应用；给出 existing 时改为给它增加权限。 */
async function register(
  flow: SignInFlow,
  grants: readonly GrantId[],
  existing: AppCredentials | null,
): Promise<AppCredentials> {
  const { context, options, prompter } = flow;
  // 新用户还不知道用的是飞书还是 Lark，一律从飞书开始，平台认出来之后再换。
  let brand = existing?.brand ?? "feishu";
  const scopes = requestedScopes(grants);
  const accounts = () => originsOf(brand, options).accounts;
  const code = await beginRegistration(context, accounts(), context.signal);
  prompter.scan({
    ...(existing ? extendAppStep(grants) : createAppStep(grants)),
    url: registrationUrl(code.url, scopes, existing),
    userCode: code.userCode,
    expiresAt: code.expiresAt,
  });
  const poll = async () => {
    const answer = await pollRegistration(context, accounts(), code.deviceCode, context.signal);
    const switched = answer.brand === "lark" && brand === "feishu";
    if (switched) brand = "lark";
    return { answer, switched };
  };
  const app = await pollUntilDone(flow, code, async () => {
    const { answer, switched } = await poll();
    // 凭证只在它自己的域名上领取，换过去马上再问一次。
    return switched && answer.state !== "done" ? (await poll()).answer : answer;
  });
  if (!app) throw new ConnectorError("login-expired");
  const kept = app.id === existing?.id ? existing.scopes : [];
  return { ...app, brand, scopes: [...new Set([...kept, ...scopes])] };
}

/** 应用已经建好，这时因为网络抖动放弃，下次又要重新建一个。 */
function requestCode(
  flow: SignInFlow,
  app: AppCredentials,
  scopes: readonly string[],
): Promise<DeviceCode> {
  const { context, options } = flow;
  const { accounts } = originsOf(app.brand, options);
  return persistently(flow, () =>
    beginAuthorization(context, accounts, app, scopes, context.signal),
  );
}

async function authorize(
  flow: SignInFlow,
  app: AppCredentials,
  grants: readonly GrantId[],
  second: boolean,
): Promise<Authorization> {
  const { context, options, prompter } = flow;
  const { accounts } = originsOf(app.brand, options);
  const step: StepText = authorizeStep(grants, second);
  for (let attempt = 0; attempt < AUTHORIZATION_CODES; attempt++) {
    const code = await requestCode(flow, app, requestedScopes(grants));
    prompter.scan({ ...step, url: code.url, userCode: code.userCode, expiresAt: code.expiresAt });
    const authorization = await pollUntilDone(flow, code, () =>
      pollAuthorization(context, accounts, app, code.deviceCode, context.signal),
    );
    if (authorization) return authorization;
  }
  throw new ConnectorError("login-expired");
}

/** 过期时返回 null。断网时一直等到过期：网络恢复后，用户在手机上的确认仍然有效。 */
async function pollUntilDone<T>(
  { context, wait }: SignInFlow,
  code: DeviceCode,
  ask: () => Promise<DeviceAnswer<T>>,
): Promise<T | null> {
  let intervalMs = code.intervalMs;
  let failure: ConnectorError | null = null;
  const slower = (ms: number) => {
    intervalMs = Math.min(LONGEST_INTERVAL_MS, intervalMs + ms);
  };
  while (context.now() < code.expiresAt) {
    await wait(intervalMs, context.signal);
    let answer: DeviceAnswer<T>;
    try {
      answer = await ask();
      failure = null;
    } catch (error) {
      if (!isTransient(error)) throw asLoginFailure(error);
      failure = error;
      slower(1_000);
      continue;
    }
    switch (answer.state) {
      case "done":
        return answer.value;
      case "denied":
        throw new ConnectorError("login-denied");
      case "expired":
        return null;
      case "slow-down":
        slower(SLOW_DOWN_MS);
        break;
      case "pending":
        break;
    }
  }
  if (failure) throw failure;
  return null;
}

/** 登录时还没有授权可言，“授权已失效”在这里就是登录没成功。 */
function asLoginFailure(error: unknown): unknown {
  return error instanceof FeishuApiError && error.code === "signed-out"
    ? new ConnectorError("login-failed", { detail: error.detail, traceId: error.traceId })
    : error;
}

/** 平台暂时出错时多试几次。 */
async function persistently<T>({ context, wait }: SignInFlow, task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt === ATTEMPTS || !isTransient(error)) throw asLoginFailure(error);
      await wait(attempt * 1_000, context.signal);
    }
  }
}

/** 读不到本人信息时照样算登录成功，只是界面上没有姓名，也认不出是不是同一个人。 */
async function readIdentity(flow: SignInFlow, target: ApiTarget): Promise<ConnectorIdentity> {
  const { context } = flow;
  try {
    const user = await persistently(flow, () => requestData(target, USER_INFO, context.signal));
    const tenant = optionalText(user.tenant_key);
    // open_id 换一个应用就变，应用重建后会把同一个人当成别人；union_id 在组织内不变。
    const person = optionalText(user.union_id);
    return {
      key: tenant && person ? `${tenant}:${person}` : null,
      name: optionalText(user.name) ?? optionalText(user.en_name),
      organization: null,
    };
  } catch (error) {
    if (context.signal.aborted || !(error instanceof ConnectorError)) throw error;
    context.logger.warn("feishu identity unavailable", { code: error.code });
    return { key: null, name: null, organization: null };
  }
}

const USER_INFO: ApiRequest = { route: "user-info", path: "/authen/v1/user_info" };
