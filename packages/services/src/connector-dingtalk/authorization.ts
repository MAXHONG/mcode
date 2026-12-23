import { randomUUID } from "node:crypto";
import {
  type AuthorizationServerMetadata,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  type FetchLike,
  OAuthError,
  type OAuthTokens,
  refreshAuthorization,
  registerClient,
  RegistrationRejectedError,
  startAuthorization,
} from "@modelcontextprotocol/client";
import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import { createBoundedFetch } from "./boundedFetch.js";
import { type DingtalkService, serviceUrl } from "./tools.js";

/**
 * 企业管理员按这个名字开关 OAuth 渠道，区分大小写、完整匹配。改一个字就等于换了渠道，
 * 所以不能带版本号、服务名或电脑名。
 */
const CLIENT_NAME = "Mcode";
const SCOPE = "user";

/** 应用信息和令牌必须整组保存：令牌只对签发它的那次注册和授权服务器有效。 */
export interface ServiceCredential {
  /** 每次换新令牌都变，用来判断别的进程是不是已经刷新过。 */
  generation: string;
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  accessToken: string;
  refreshToken: string | null;
  /** 平台没给有效期时为 null，等 401 再刷新。 */
  expiresAt: number | null;
}

export interface AuthorizationContext {
  /** MCP 服务的地址；授权服务器的地址从它的元数据得到。 */
  mcpOrigin: string;
  fetch: typeof fetch;
  now(): number;
  signal: AbortSignal;
}

/** 刷新时占着跨进程的锁，最多三次请求；加起来要短于别的进程等锁的时间（45 秒）。 */
const REFRESH_REQUEST_TIMEOUT_MS = 12_000;

export interface PendingAuthorization {
  url: string;
  complete(code: string): Promise<ServiceCredential>;
}

/** 注册客户端并生成要在浏览器打开的官方链接。回调端口每次不同，所以每次都重新注册。 */
export async function beginAuthorization(
  context: AuthorizationContext,
  service: DingtalkService,
  callback: { redirectUri: string; state: string },
): Promise<PendingAuthorization> {
  const fetchFn = createBoundedFetch(context.fetch, () => context.signal);
  const resource = serviceUrl(context.mcpOrigin, service);
  return guard(context, "login-failed", async () => {
    const { issuer, metadata } = await discover(context, resource, fetchFn);
    const client = await registerClient(issuer, {
      metadata,
      clientMetadata: {
        client_name: CLIENT_NAME,
        redirect_uris: [callback.redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      scope: SCOPE,
      fetchFn,
    });
    const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
      metadata,
      clientInformation: client,
      redirectUrl: callback.redirectUri,
      scope: SCOPE,
      state: callback.state,
      resource,
    });
    return {
      url: authorizationUrl.href,
      complete: (code) =>
        guard(context, "login-failed", async () => {
          const tokens = await exchangeAuthorization(issuer, {
            metadata,
            clientInformation: client,
            authorizationCode: code,
            codeVerifier,
            redirectUri: callback.redirectUri,
            resource,
            fetchFn,
          });
          return toCredential(context.now(), tokens, {
            issuer,
            clientId: client.client_id,
            clientSecret: client.client_secret ?? null,
            refreshToken: null,
          });
        }),
    };
  });
}

/** 用刷新令牌换一组新的。平台明确说授权无效时抛 signed-out，断网和平台故障抛各自的错误。 */
export async function refreshCredential(
  context: AuthorizationContext,
  service: DingtalkService,
  current: ServiceCredential,
): Promise<ServiceCredential> {
  const { refreshToken } = current;
  if (!refreshToken) throw new ConnectorError("signed-out");
  const fetchFn = createBoundedFetch(
    context.fetch,
    () => context.signal,
    REFRESH_REQUEST_TIMEOUT_MS,
  );
  const resource = serviceUrl(context.mcpOrigin, service);
  return guard(context, "signed-out", async () => {
    const { issuer, metadata } = await discover(context, resource, fetchFn);
    // 换了授权服务器就不能把旧的刷新令牌发过去。
    if (issuer !== current.issuer) throw new ConnectorError("signed-out");
    const tokens = await refreshAuthorization(issuer, {
      metadata,
      clientInformation: {
        client_id: current.clientId,
        ...(current.clientSecret ? { client_secret: current.clientSecret } : {}),
      },
      refreshToken,
      resource,
      fetchFn,
    });
    return toCredential(context.now(), tokens, current);
  });
}

async function discover(
  context: AuthorizationContext,
  resource: string,
  fetchFn: FetchLike,
): Promise<{ issuer: string; metadata: AuthorizationServerMetadata }> {
  const { authorization_servers: servers } = await discoverOAuthProtectedResourceMetadata(
    resource,
    undefined,
    fetchFn,
  );
  const issuer = servers?.[0];
  if (!issuer) throw new ConnectorError("platform-changed");
  requireDingtalkUrl(context.mcpOrigin, issuer);
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn });
  if (!metadata) throw new ConnectorError("platform-changed");
  const { authorization_endpoint, token_endpoint, registration_endpoint } = metadata;
  for (const endpoint of [authorization_endpoint, token_endpoint, registration_endpoint]) {
    if (endpoint) requireDingtalkUrl(context.mcpOrigin, endpoint);
  }
  return { issuer, metadata };
}

/** 元数据里的地址会收到授权码和刷新令牌，只认钉钉自己的域名。 */
function requireDingtalkUrl(mcpOrigin: string, value: string): void {
  const url = URL.canParse(value) ? new URL(value) : null;
  const gateway = new URL(mcpOrigin);
  const trusted =
    url?.protocol === gateway.protocol &&
    (url.hostname === gateway.hostname || url.hostname.endsWith(".dingtalk.com"));
  if (!trusted) throw new ConnectorError("platform-changed");
}

const REJECTED = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "access_denied",
]);

/** SDK 的错误里有平台原文，甚至有我们发出去的内容，只留下错误码。 */
async function guard<T>(
  context: AuthorizationContext,
  rejected: ConnectorIssueCode,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof ConnectorError) throw error;
    if (error instanceof RegistrationRejectedError) throw new ConnectorError("login-failed");
    if (error instanceof OAuthError) {
      throw new ConnectorError(REJECTED.has(error.code) ? rejected : "platform-failed");
    }
    throw new ConnectorError("platform-changed");
  }
}

function toCredential(
  now: number,
  tokens: OAuthTokens,
  previous: Pick<ServiceCredential, "issuer" | "clientId" | "clientSecret" | "refreshToken">,
): ServiceCredential {
  return {
    generation: randomUUID(),
    issuer: previous.issuer,
    clientId: previous.clientId,
    clientSecret: previous.clientSecret,
    accessToken: tokens.access_token,
    // 没有给新的就继续用原来的。
    refreshToken: tokens.refresh_token ?? previous.refreshToken,
    expiresAt: tokens.expires_in === undefined ? null : now + tokens.expires_in * 1000,
  };
}
