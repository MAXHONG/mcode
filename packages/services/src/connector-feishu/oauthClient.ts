import { gzipSync } from "node:zlib";
import type { ConnectorIssueCode } from "@mcode/shared";
import { requestBytes } from "#src/connectors/driverKit.js";
import { FeishuApiError, readJson, traceOf } from "./apiErrors.js";
import type { AppCredentials, UserTokens } from "./credentials.js";
import type { FeishuBrand } from "./endpoints.js";
import {
  fieldsOf,
  optionalText,
  platformChanged,
  secondsOf,
  textOf,
  type Fields,
} from "./payload.js";

/** 飞书账号域的接口：创建应用、设备授权、换发和撤销令牌。都是表单请求，返回形状与业务接口不同。 */

/** 换新令牌时持有凭证锁，别的进程最多等 45 秒：两次请求必须在这之内结束。 */
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1024 * 1024;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export interface OAuthContext {
  fetch: typeof fetch;
  now(): number;
}

/** 一次等用户确认的扫码。 */
export interface DeviceCode {
  deviceCode: string;
  userCode: string | null;
  /** 原始链接；二维码内容就是它，不能重新编码。 */
  url: string;
  intervalMs: number;
  expiresAt: number;
}

export type DeviceAnswer<T> =
  | { state: "pending" | "slow-down" | "denied" | "expired" }
  | { state: "done"; value: T };

export type RegistrationAnswer = DeviceAnswer<Pick<AppCredentials, "id" | "secret">> & {
  /** 平台认出扫码的人属于哪一套服务；可能和“还在等待”一起返回。 */
  brand: FeishuBrand | null;
};

export async function beginRegistration(
  context: OAuthContext,
  accounts: string,
  signal: AbortSignal,
): Promise<DeviceCode> {
  const reply = await post(context, `${accounts}/oauth/v1/app/registration`, signal, {
    action: "begin",
    archetype: "PersonalAgent",
    auth_method: "client_secret",
    request_user_info: "open_id tenant_brand",
  });
  return readDeviceCode(succeeded(reply), context.now(), 600);
}

export async function pollRegistration(
  context: OAuthContext,
  accounts: string,
  deviceCode: string,
  signal: AbortSignal,
): Promise<RegistrationAnswer> {
  const reply = await post(context, `${accounts}/oauth/v1/app/registration`, signal, {
    action: "poll",
    device_code: deviceCode,
  });
  const { payload } = reply;
  const user = payload.user_info ? fieldsOf(payload.user_info) : {};
  const tenant = optionalText(user.tenant_brand);
  const brand = tenant === "lark" || tenant === "feishu" ? tenant : null;
  const waiting = waitingState(payload.error);
  if (waiting) return { state: waiting, brand };
  succeeded(reply);
  const id = optionalText(payload.client_id);
  const secret = optionalText(payload.client_secret);
  // 换到 Lark 之前，飞书这边可能只给出租户信息，没有凭证。
  if (!id || !secret) return { state: "pending", brand };
  return { state: "done", value: { id, secret }, brand };
}

/**
 * 在确认页链接上预填权限；给出 existing 时是给那个应用增加权限，否则新建一个。
 * addons 的形状多一个键，确认页就会不作声地丢掉整组权限。
 */
export function registrationUrl(
  url: string,
  scopes: readonly string[],
  existing: Pick<AppCredentials, "id"> | null,
): string {
  const addons = {
    preset: false,
    scopes: { tenant: [], user: scopes },
    events: { items: { tenant: [], user: [] } },
    callbacks: { items: [] },
  };
  if (!URL.canParse(url)) throw platformChanged();
  const target = new URL(url);
  const parameters = {
    from: "sdk",
    source: "node-sdk/mcode",
    tp: "sdk",
    addons: gzipSync(JSON.stringify(addons)).toString("base64url"),
    // 新建时不许选已有的应用，免得改动别人正在用的那个；带上 createOnly 时平台会忽略 clientID。
    ...(existing ? { clientID: existing.id } : { name: "{user} 的 Mcode", createOnly: "true" }),
  };
  for (const [key, value] of Object.entries(parameters)) target.searchParams.set(key, value);
  return target.href;
}

export async function beginAuthorization(
  context: OAuthContext,
  accounts: string,
  app: AppCredentials,
  scopes: readonly string[],
  signal: AbortSignal,
): Promise<DeviceCode> {
  const basic = Buffer.from(`${app.id}:${app.secret}`).toString("base64");
  const reply = await post(
    context,
    `${accounts}/oauth/v1/device_authorization`,
    signal,
    { client_id: app.id, scope: scopes.join(" ") },
    { authorization: `Basic ${basic}` },
  );
  return readDeviceCode(succeeded(reply), context.now(), 240);
}

export interface Authorization {
  tokens: UserTokens;
  /** 平台写给用户的说明，例如哪些权限在等审核；只显示，不据此判断。 */
  message: string | null;
}

export async function pollAuthorization(
  context: OAuthContext,
  accounts: string,
  app: AppCredentials,
  deviceCode: string,
  signal: AbortSignal,
): Promise<DeviceAnswer<Authorization>> {
  const reply = await post(context, `${accounts}/oauth/v3/token`, signal, {
    grant_type: DEVICE_GRANT,
    device_code: deviceCode,
    client_id: app.id,
    client_secret: app.secret,
  });
  const waiting = waitingState(reply.payload.error);
  if (waiting) return { state: waiting };
  const payload = succeeded(reply);
  const tokens = readTokens(payload, context.now(), scopesOf(textOf(payload.scope)));
  return { state: "done", value: { tokens, message: optionalText(payload.status_message) } };
}

/** 刷新令牌只能用一次；调用方必须持有凭证锁，并把结果先落盘。 */
export async function refreshTokens(
  context: OAuthContext,
  accounts: string,
  app: AppCredentials,
  current: { refreshToken: string; scopes: readonly string[] },
  signal: AbortSignal,
): Promise<UserTokens> {
  const reply = await post(context, `${accounts}/oauth/v3/token`, signal, {
    grant_type: "refresh_token",
    refresh_token: current.refreshToken,
    client_id: app.id,
    client_secret: app.secret,
  });
  const payload = succeeded(reply);
  // 旧的刷新令牌已经作废，少了权限说明也要把新令牌存下来。
  const scope = typeof payload.scope === "string" ? scopesOf(payload.scope) : [...current.scopes];
  return readTokens(payload, context.now(), scope);
}

export async function revokeToken(
  context: OAuthContext,
  accounts: string,
  app: AppCredentials,
  token: { value: string; type: "refresh_token" | "access_token" },
  signal: AbortSignal,
): Promise<void> {
  const response = await send(context, `${accounts}/oauth/v1/revoke`, signal, {
    client_id: app.id,
    client_secret: app.secret,
    token: token.value,
    token_type_hint: token.type,
  });
  // 成功时可能什么都不返回。
  if (response.status < 400 && response.body.byteLength === 0) return;
  succeeded({ payload: readJson(response), status: response.status, headers: response.headers });
}

/** 应用已经不在了，或者密钥已经失效：只能重新创建。 */
export function isAppGone(error: unknown): boolean {
  return (
    error instanceof FeishuApiError &&
    error.code === "app-unavailable" &&
    APP_GONE.has(error.platformCode)
  );
}

/** 0 是平台只说了 invalid_client，没有给出 code。 */
const APP_GONE = new Set([0, 20002, 20048, 99991543]);

interface OAuthReply {
  payload: Fields;
  status: number;
  headers: Headers;
}

async function post(
  context: OAuthContext,
  url: string,
  signal: AbortSignal,
  form: Record<string, string>,
  headers: Record<string, string> = {},
): Promise<OAuthReply> {
  const response = await send(context, url, signal, form, headers);
  return { payload: readJson(response), status: response.status, headers: response.headers };
}

function send(
  context: OAuthContext,
  url: string,
  signal: AbortSignal,
  form: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return requestBytes(context.fetch, url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form).toString(),
    signal,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_BYTES,
  });
}

function waitingState(error: unknown): "pending" | "slow-down" | "denied" | "expired" | null {
  switch (error) {
    case "authorization_pending":
      return "pending";
    case "slow_down":
      return "slow-down";
    case "access_denied":
      return "denied";
    case "expired_token":
    case "invalid_grant":
      return "expired";
    default:
      return null;
  }
}

/** 创建应用的接口成功时没有 code，令牌接口成功时 code 为 0。 */
function succeeded({ payload, status, headers }: OAuthReply): Fields {
  const code = typeof payload.code === "number" ? payload.code : 0;
  if (status < 400 && code === 0 && !payload.error) return payload;
  const transient = status >= 500 || TRANSIENT.has(code);
  const kind = OAUTH_CODES.get(code) ?? OAUTH_ERRORS.get(String(payload.error));
  throw new FeishuApiError(
    transient ? "platform-failed" : (kind ?? "platform-failed"),
    code,
    transient,
    { ...(code ? { detail: String(code) } : {}), ...traceOf(headers) },
  );
}

const TRANSIENT = new Set([20050, 20072]);

const OAUTH_CODES: ReadonlyMap<number, ConnectorIssueCode> = new Map([
  // 授权已经失效，只能由本人重新登录。
  ...[20008, 20024, 20026, 20037, 20064, 20066, 20073, 20074].map(
    (code) => [code, "signed-out"] as const,
  ),
  ...[20002, 20009, 20010, 20048, 20069, 99991543].map(
    (code) => [code, "app-unavailable"] as const,
  ),
  ...[21000, 21001].map((code) => [code, "blocked-by-admin"] as const),
  ...[20027, 20068].map((code) => [code, "permission-missing"] as const),
]);

/** 没有给出 code 时按标准的错误名判断。 */
const OAUTH_ERRORS: ReadonlyMap<string, ConnectorIssueCode> = new Map([
  ["invalid_grant", "signed-out"],
  ["invalid_client", "app-unavailable"],
  ["unauthorized_client", "app-unavailable"],
  ["invalid_scope", "permission-missing"],
]);

function readDeviceCode(payload: Fields, now: number, defaultSeconds: number): DeviceCode {
  // 创建应用的接口写作 expire_in，设备授权写作 expires_in。
  const lifetime = payload.expire_in ?? payload.expires_in ?? defaultSeconds;
  return {
    deviceCode: textOf(payload.device_code),
    userCode: optionalText(payload.user_code),
    url: textOf(payload.verification_uri_complete ?? payload.verification_uri),
    intervalMs: Math.max(1, secondsOf(payload.interval ?? 5)) * 1000,
    expiresAt: now + secondsOf(lifetime) * 1000,
  };
}

function readTokens(payload: Fields, now: number, scopes: string[]): UserTokens {
  return {
    accessToken: textOf(payload.access_token),
    accessExpiresAt: now + secondsOf(payload.expires_in) * 1000,
    refreshToken: optionalText(payload.refresh_token),
    scopes,
  };
}

function scopesOf(value: string): string[] {
  return value.split(/\s+/u).filter(Boolean);
}
