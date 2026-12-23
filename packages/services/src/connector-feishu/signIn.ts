import { ConnectorError, type ConnectorGrantState, type ConnectorText } from "@mcode/shared";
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
import { originsOf, type FeishuBrand } from "./endpoints.js";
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
  documentsGrant,
  missingRequiredScopes,
  REQUESTED_SCOPES,
  type RequiredScope,
} from "./scopes.js";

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

/** 两次扫码：先创建只属于这个人的应用，再由本人授权它读文档。已有应用时只要第二次。 */
export async function signIn(
  flow: SignInFlow,
  request: ConnectorSignInRequest,
): Promise<ConnectorSignInResult> {
  const saved = readSecrets(request.current).app;
  const { app, authorization } = await authorizeSaved(flow, saved);
  flow.prompter.working();

  const { tokens, message } = authorization;
  const target: ApiTarget = {
    fetch: flow.context.fetch,
    now: () => flow.context.now(),
    open: originsOf(app.brand, flow.options).open,
    accessToken: tokens.accessToken,
  };
  const identity = await readIdentity(flow, target);
  const grant = await documentsState(flow, target, tokens.scopes, message);
  flow.context.logger.info("feishu signed in", {
    brand: app.brand,
    reusedApp: app === saved,
    documents: grant.state,
    refreshable: tokens.refreshToken !== null,
  });
  const notes = [message, tokens.refreshToken ? null : noRefreshNote(app)];
  return {
    identity,
    grants: [grant],
    secrets: { app, tokens },
    note: notes.filter(Boolean).join("\n") || null,
  };
}

async function authorizeSaved(flow: SignInFlow, saved: AppCredentials | null) {
  if (saved) {
    try {
      return { app: saved, authorization: await authorize(flow, saved, AUTHORIZE_AGAIN) };
    } catch (error) {
      // 应用被删掉、密钥重置过，或者缺了权限：继续用它永远登录不上，只能重新创建。
      const lacksScope = error instanceof ConnectorError && error.code === "permission-missing";
      if (!isAppGone(error) && !lacksScope) throw error;
    }
  }
  const app = await register(flow);
  return { app, authorization: await authorize(flow, app, AUTHORIZE_NEW) };
}

async function register(flow: SignInFlow): Promise<AppCredentials> {
  const { context, options, prompter } = flow;
  // 还不知道对方用的是飞书还是 Lark，一律从飞书开始，平台认出来之后再换。
  let brand: FeishuBrand = "feishu";
  const accounts = () => originsOf(brand, options).accounts;
  const code = await beginRegistration(context, accounts(), context.signal);
  prompter.scan({
    ...REGISTER,
    url: registrationUrl(code.url, REQUESTED_SCOPES),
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
  return { ...app, brand };
}

async function authorize(
  flow: SignInFlow,
  app: AppCredentials,
  step: { title: ConnectorText; description: ConnectorText },
): Promise<Authorization> {
  const { context, options, prompter } = flow;
  const { accounts } = originsOf(app.brand, options);
  for (let attempt = 0; attempt < AUTHORIZATION_CODES; attempt++) {
    // 应用已经建好，这时因为网络抖动放弃，下次又要重新建一个。
    const code = await persistently(flow, () =>
      beginAuthorization(context, accounts, app, REQUESTED_SCOPES, context.signal),
    );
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

/** 判断少了什么只看平台返回的权限；是没勾选还是在等审核，用一次便宜的请求问平台。 */
async function documentsState(
  { context }: SignInFlow,
  target: ApiTarget,
  scopes: readonly string[],
  message: string | null,
): Promise<ConnectorGrantState> {
  const [missing] = missingRequiredScopes(scopes);
  if (!missing) return documentsGrant("granted");
  try {
    await requestData(target, PROBES[missing], context.signal);
  } catch (error) {
    if (context.signal.aborted || !(error instanceof ConnectorError)) throw error;
    const waitingForReview =
      message !== null && error instanceof FeishuApiError && error.platformCode === APP_LACKS_SCOPE;
    if (waitingForReview) return documentsGrant("pending-review");
  }
  return documentsGrant("missing");
}

const APP_LACKS_SCOPE = 99991672;

const USER_INFO: ApiRequest = { route: "user-info", path: "/authen/v1/user_info" };

/** 只用来看权限错误；平台先核对权限再找内容，所以 id 随便写一个。 */
const PROBES: Record<RequiredScope, ApiRequest> = {
  "wiki:space:retrieve": { route: "wiki-spaces", path: "/wiki/v2/spaces?page_size=1" },
  "wiki:node:retrieve": { route: "wiki-children", path: "/wiki/v2/spaces/0/nodes" },
  "wiki:node:read": { route: "wiki-node", path: "/wiki/v2/spaces/get_node?token=probe" },
  "space:document:retrieve": { route: "drive-children", path: "/drive/v1/files?page_size=1" },
  "drive:drive.metadata:readonly": {
    route: "drive-root",
    path: "/drive/explorer/v2/root_folder/meta",
  },
  "drive:file:download": { route: "file-download", path: "/drive/v1/files/probe/download" },
  "docx:document:readonly": { route: "docx-blocks", path: "/docx/v1/documents/probe/blocks" },
  "sheets:spreadsheet:readonly": {
    route: "sheet-list",
    path: "/sheets/v3/spreadsheets/probe/sheets/query",
  },
  "bitable:app:readonly": { route: "bitable-app", path: "/bitable/v1/apps/probe" },
};

function noRefreshNote({ id, brand }: AppCredentials): string {
  const { open } = originsOf(brand, {});
  const url = `${open}/app/${id}/safe`;
  return brand === "lark"
    ? `This authorization cannot be renewed automatically and expires in about 2 hours. Open ${url}, turn on refreshing user_access_token, then sign in again.`
    : `这次授权不能自动续期，大约 2 小时后要重新登录。请打开 ${url}，开启“刷新 user_access_token”，再重新登录一次。`;
}

const REGISTER = {
  title: { "zh-CN": "第 1 步：创建你的飞书应用", "en-US": "Step 1: Create your Feishu app" },
  description: {
    "zh-CN": "用飞书扫码，或在浏览器里打开链接，确认创建。这个应用只属于你，用来读取文档。",
    "en-US":
      "Scan with Feishu or Lark, or open the link in a browser, and confirm. The app belongs only to you and is used to read documents.",
  },
};

const AUTHORIZE_DESCRIPTION = {
  "zh-CN": "再用飞书扫一次码，或打开链接，同意列出的权限。去掉勾选的部分会读不到。",
  "en-US":
    "Scan again or open the link, then approve the listed permissions. Anything you uncheck cannot be read.",
};

const AUTHORIZE_NEW = {
  title: { "zh-CN": "第 2 步：授权读取文档", "en-US": "Step 2: Allow reading documents" },
  description: AUTHORIZE_DESCRIPTION,
};

const AUTHORIZE_AGAIN = {
  title: { "zh-CN": "授权读取文档", "en-US": "Allow reading documents" },
  description: {
    "zh-CN": "用飞书扫码，或打开链接，同意列出的权限。去掉勾选的部分会读不到。",
    "en-US":
      "Scan with Feishu or Lark, or open the link, then approve the listed permissions. Anything you uncheck cannot be read.",
  },
};
