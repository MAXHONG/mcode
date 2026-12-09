/* eslint-disable max-lines -- HTTP、WebSocket 与静态资源路由集中注册，保持同一鉴权顺序。 */
import { execFile } from "node:child_process";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { access, mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { promisify } from "node:util";
import { resolveServerOsUser } from "@mcode/shared/node";
import * as nodePath from "node:path";
import { basename, extname, join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import type { WebSocket } from "ws";
import {
  Emitter,
  VSBuffer,
  SocketProtocol,
  ChannelServer,
  ChannelClient,
  LoggingChannelServer,
  type ISocket,
} from "@mcode/rpc";
import type { TopicResourcePeers } from "@mcode/services/node";
import { TOPIC_RESOURCE_RELAY_CHANNEL } from "@mcode/shared";
import {
  ServiceCollection,
  IMcodeAgentService,
  createMcodeAgentConnectionScope,
  IBotsService,
  IProviderProvisioningTargetService,
} from "@mcode/services";
import {
  botProviders,
  formatLogPrefix,
  serverRemoteInfoOutputSchema,
  SERVER_REMOTE_PROTOCOL_VERSION,
  MCODE_RPC_HOST_CAPABILITY_HEADER,
  MCODE_COMPATIBILITY_MANIFEST,
  MCODE_VERSION,
  type BotProvider,
  type ServerRemoteInfo,
  type ServerRemoteWorkspaceInfo,
  type UpdateStatePayload,
} from "@mcode/shared";
import {
  SourceServerWorkspaceIdentityChannelServer,
  type SourceServerWorkspaceIdentityMapper,
} from "@mcode/services/node";
import { createHostCapabilityStore } from "./hostCapability.js";
import type { ServerWebRemoteControl } from "./web-remote-control/serverWebRemoteControl.js";
import {
  WEB_AUTH_SESSION_COOKIE,
  validateWebAuthPassword,
  validateWebAuthUsername,
  type WebPasswordAuth,
} from "./webPasswordAuth.js";

function wrapWebSocket(ws: WebSocket): ISocket {
  const onData = new Emitter<VSBuffer>();
  const onClose = new Emitter<void>();
  const onEnd = new Emitter<void>();

  ws.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
    onData.fire(VSBuffer.wrap(new Uint8Array(buf)));
  });
  ws.on("close", () => {
    onClose.fire();
    onEnd.fire();
  });
  ws.on("error", () => {
    onClose.fire();
    onEnd.fire();
  });

  return {
    onData: onData.event,
    onClose: onClose.event,
    onEnd: onEnd.event,
    write(buffer: VSBuffer) {
      if (ws.readyState === ws.OPEN) {
        ws.send(buffer.buffer);
      }
    },
    end() {
      ws.close();
    },
    drain() {
      return Promise.resolve();
    },
    dispose() {
      ws.close();
    },
  };
}

const log = (...args: unknown[]) =>
  console.log(formatLogPrefix("mcode-server:http", process.pid), ...args);

function setupChannelServer(
  ws: WebSocket,
  services: ServiceCollection,
  clientMode: "desktop-continuous" | "web-remote-replayable",
  workspaceIdentityMapper?: SourceServerWorkspaceIdentityMapper,
  resourcePeers?: TopicResourcePeers,
) {
  const socket = wrapWebSocket(ws);
  const protocol = new SocketProtocol(socket);
  const rawServer = new ChannelServer(protocol, "server");
  // 用日志中间件包装，统一记录所有 RPC 调用
  const loggedServer = new LoggingChannelServer(rawServer, log);
  const server = workspaceIdentityMapper
    ? new SourceServerWorkspaceIdentityChannelServer(loggedServer, workspaceIdentityMapper)
    : loggedServer;
  const agentService = services.getOptional(IMcodeAgentService);
  const reverseClient =
    clientMode === "desktop-continuous" && resourcePeers ? new ChannelClient(protocol) : undefined;
  const peer = reverseClient
    ? resourcePeers?.attach(reverseClient.getChannel(TOPIC_RESOURCE_RELAY_CHANNEL))
    : undefined;
  const connectionScope = agentService
    ? createMcodeAgentConnectionScope(peer ? peer.wrapAgent(agentService) : agentService, {
        connectionId: `server-ws-${randomUUID()}`,
        clientMode,
        role: clientMode === "desktop-continuous" ? "trusted-host-relay" : "terminal-client",
      })
    : undefined;
  const overrides = new Map<string, unknown>();
  if (connectionScope) {
    overrides.set(IMcodeAgentService.channelName, connectionScope.service);
  }
  // Provisioning 携带跨 Environment 凭据，只允许 Desktop trusted host 使用；普通 Web
  // remote/replayable 客户端即使知道频道名，也不能获得 target 写入接口。
  if (
    clientMode !== "desktop-continuous" &&
    services.getOptional(IProviderProvisioningTargetService)
  ) {
    overrides.set(IProviderProvisioningTargetService.channelName, {
      apply: async () => {
        throw new Error("Provider Provisioning 仅支持受信 Desktop Host");
      },
    });
  }
  services.exposeOnChannelServer(server, overrides);
  socket.onClose(() => {
    peer?.dispose();
    reverseClient?.dispose();
    void connectionScope?.dispose();
    rawServer.dispose();
  });
}

export interface HttpServerOptions {
  topicResourcePeers?: TopicResourcePeers;
  serverId?: string;
  virtualProjects?: boolean;
  migrationFailedPathCount?: number;
  workspaceIdentityMapper?: SourceServerWorkspaceIdentityMapper;
  name?: string;
  host?: string;
  authRequired?: boolean;
  authToken?: string;
  /** 额外允许发起 WebSocket 的浏览器 Origin；默认只允许同源。也可用 MCODE_SERVER_ALLOWED_ORIGINS 配置。 */
  allowedOrigins?: readonly string[];
  spaFallback?: boolean;
  staticRoot?: string;
  workspaces?: ServerRemoteWorkspaceInfo[];
  /** 手机扫码远控（经 z.ai relay）；仅 Linux Web 发行版注入。 */
  webRemoteControl?: Promise<ServerWebRemoteControl> | ServerWebRemoteControl;
  /** 账号密码登录（Linux Web 发行版）。设置密码后浏览器必须用账号密码登录，URL 令牌不再生效。 */
  passwordAuth?: WebPasswordAuth;
}

function readTrimmedEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function resolveHttpServerId(options: HttpServerOptions = {}): string {
  return (
    options.serverId?.trim() || readTrimmedEnv("MCODE_SERVER_ID") || hostname() || "mcode-server"
  );
}

function resolveServerWorkspaces(options: HttpServerOptions): ServerRemoteWorkspaceInfo[] {
  if (options.workspaces) {
    return options.workspaces;
  }
  const workspacePath = readTrimmedEnv("MCODE_SERVER_WORKSPACE") || process.cwd();
  return [
    {
      path: workspacePath,
      label: basename(workspacePath) || workspacePath,
    },
  ];
}

function createServerInfo(options: HttpServerOptions): ServerRemoteInfo {
  return serverRemoteInfoOutputSchema.parse({
    serverId: resolveHttpServerId(options),
    ...(options.name?.trim() || readTrimmedEnv("MCODE_SERVER_NAME")
      ? { name: options.name?.trim() || readTrimmedEnv("MCODE_SERVER_NAME") }
      : {}),
    version: MCODE_VERSION,
    protocolVersion: SERVER_REMOTE_PROTOCOL_VERSION,
    authRequired: options.authRequired ?? Boolean(readTrimmedEnv("MCODE_SERVER_TOKEN")),
    workspaces: resolveServerWorkspaces(options),
    compatibility: MCODE_COMPATIBILITY_MANIFEST,
    migration: { failedPathCount: options.migrationFailedPathCount ?? 0 },
    identity: { osUser: resolveServerOsUser(), hostname: hostname() },
    capabilities: {
      desktopContinuous: true,
      websocketRpc: true,
      ...(options.virtualProjects ? { virtualProjects: true } : {}),
      processResourceTelemetry: true,
      remoteConversationTelemetry: true,
    },
  });
}

const mcodeLiteTokenCookieName = "mcode_lite_token";

const staticMimeTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function parseCookieHeader(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

// 修复原因：令牌比较原先使用 `===`，响应耗时会随公共前缀长度变化，局域网内可被逐字节
// 计时探测。这里先比较长度再用 timingSafeEqual，长度不同直接拒绝（长度本身不是秘密）。
function tokensEqual(candidate: string | null | undefined, token: string): boolean {
  if (typeof candidate !== "string") return false;
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(token, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function readBearerToken(c: Context): string | undefined {
  const header = c.req.header("authorization");
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

function readCookieToken(c: Context): string | undefined {
  const raw = parseCookieHeader(c.req.header("cookie")).get(mcodeLiteTokenCookieName);
  if (raw === undefined) return undefined;
  try {
    // Set-Cookie 写入时做了 encodeURIComponent，读取时必须对称解码，否则含特殊字符的
    // 自定义 `--token` 只能在首个 `?token=` 请求里生效，之后的 Cookie 请求全部 401。
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function hasValidLiteToken(c: Context, token: string): boolean {
  const authorization = c.req.header("authorization");
  if (
    authorization?.startsWith("Bearer ") &&
    authorization.slice("Bearer ".length).trim() === token
  ) {
    return true;
  }
  const url = new URL(c.req.url);
  if (tokensEqual(url.searchParams.get("token"), token)) {
    c.header(
      "Set-Cookie",
      `${mcodeLiteTokenCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`,
    );
    return true;
  }
  // 非浏览器客户端（curl、脚本、反向代理健康检查）可以用标准 Authorization 头传令牌，
  // 不必先访问页面换取 Cookie。
  if (tokensEqual(readBearerToken(c), token)) return true;
  return tokensEqual(readCookieToken(c), token);
}

function isTokenProtectedPath(pathname: string): boolean {
  return pathname === "/ws" || pathname.startsWith("/ws/") || pathname.startsWith("/api/");
}

function isWebSocketUpgrade(c: Context): boolean {
  return c.req.header("upgrade")?.toLowerCase() === "websocket";
}

/**
 * 浏览器发起 WebSocket 时总会带 Origin，且浏览器不对 WS 做同源限制（CSWSH）。
 * 修复原因：`/ws` 暴露终端、文件、Agent 等全部服务，任意网页都能在用户浏览器里连到
 * `ws://127.0.0.1:<port>/ws` 并借用已下发的 Cookie / 无令牌模式执行命令。这里要求
 * Origin 与请求 Host 一致（同源页面），或者属于 `MCODE_SERVER_ALLOWED_ORIGINS`
 * 白名单（例如 `pnpm dev:web` 的 Vite 代理、反向代理域名）。非浏览器客户端
 * （桌面远程连接、CLI、curl）不发送 Origin，不受影响，仍由令牌 / host capability 鉴权。
 */
function isAllowedWebSocketOrigin(c: Context, allowedOrigins: ReadonlySet<string>): boolean {
  const origin = c.req.header("origin")?.trim();
  if (!origin) return true;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (allowedOrigins.has(originUrl.origin.toLowerCase())) return true;
  const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host");
  return Boolean(host) && originUrl.host.toLowerCase() === host!.trim().toLowerCase();
}

function parseAllowedOrigins(raw: string | undefined): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const entry of raw?.split(",") ?? []) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin.toLowerCase());
    } catch {
      // 忽略无法解析的条目，避免一个拼写错误让整个白名单失效或抛出启动异常。
    }
  }
  return origins;
}

function isStaticFallbackAllowed(pathname: string): boolean {
  return !isTokenProtectedPath(pathname);
}

// 盘符路径（"Z:/x"、"Z:\x"、"Z:x"）在 Windows 的 path.resolve 下会被当作绝对/盘符相对
// 路径解析到另一块盘（含 subst 虚拟盘与映射的网络盘），一律拒绝，不做静态资源解析。
const DRIVE_QUALIFIED_PATH_PATTERN = /^[a-zA-Z]:/;

export function isPathDriveQualified(pathname: string): boolean {
  return DRIVE_QUALIFIED_PATH_PATTERN.test(pathname);
}

// pathApi 可注入便于跨平台测试。Windows 跨盘时 path.relative 返回的是绝对路径（如
// "Z:\marker.txt"），不以 ".." 开头，曾因此被误判为「在静态根内」导致越盘读取；
// relative 结果为绝对路径的一律视为越界，posix 语义不受影响。
export function isInsideDirectory(
  root: string,
  candidate: string,
  pathApi: Pick<typeof nodePath, "relative" | "isAbsolute" | "sep"> = nodePath,
): boolean {
  const diff = pathApi.relative(root, candidate);
  if (pathApi.isAbsolute(diff)) return false;
  return diff === "" || (!diff.startsWith("..") && !diff.includes(`..${pathApi.sep}`));
}

async function resolveStaticFile(
  staticRoot: string,
  pathname: string,
  spaFallback: boolean,
): Promise<string | null> {
  const root = resolve(staticRoot);
  const normalizedPathname = pathname === "/" ? "/index.html" : pathname;
  const relativePath = decodeURIComponent(normalizedPathname).replace(/^\/+/, "");
  // 盘符路径必须在 resolve 之前拦截（含 %3A 解码后的形式），否则 Windows 上会解析到
  // 静态根所在盘之外的路径；直接 404，也不进入 SPA fallback。
  if (isPathDriveQualified(relativePath)) {
    return null;
  }
  let candidate = resolve(root, relativePath);
  if (!isInsideDirectory(root, candidate)) {
    return null;
  }

  try {
    const candidateStat = await stat(candidate);
    if (candidateStat.isDirectory()) {
      candidate = resolve(candidate, "index.html");
      if (!isInsideDirectory(root, candidate)) {
        return null;
      }
      const indexStat = await stat(candidate);
      return indexStat.isFile() ? candidate : null;
    }
    if (candidateStat.isFile()) {
      return candidate;
    }
  } catch {
    // 静态资源未命中时再进入 SPA fallback，保留真实文件错误的 404 语义。
  }

  if (!spaFallback || !isStaticFallbackAllowed(pathname)) {
    return null;
  }
  const indexFile = resolve(root, "index.html");
  try {
    const indexStat = await stat(indexFile);
    return indexStat.isFile() ? indexFile : null;
  } catch {
    return null;
  }
}

function staticContentType(filePath: string): string {
  return staticMimeTypes[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/**
 * 手机扫码远控控制面：/api/web-remote-control/{status,start,refresh,stop}。
 * 与其它 /api 一样受访问令牌保护；只返回二维码 URL 与状态，配对密钥只存在服务端凭据库。
 */
function registerWebRemoteControlRoutes(
  app: Hono,
  source: HttpServerOptions["webRemoteControl"],
): void {
  const base = "/api/web-remote-control";
  const resolve = async () => {
    if (!source) throw new Error("Web remote control is not available on this server");
    return await source;
  };
  const fail = (c: Context, error: unknown) =>
    c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
  app.get(`${base}/status`, async (c) => {
    if (!source) return c.json({ status: "idle", unavailable: true });
    try {
      return c.json((await resolve()).getStatus());
    } catch (error) {
      return fail(c, error);
    }
  });
  app.post(`${base}/start`, async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { initialTaskId?: unknown };
      const initialTaskId =
        typeof body.initialTaskId === "string" && body.initialTaskId.trim()
          ? body.initialTaskId.trim()
          : undefined;
      return c.json(await (await resolve()).start({ initialTaskId }));
    } catch (error) {
      return fail(c, error);
    }
  });
  app.post(`${base}/refresh`, async (c) => {
    try {
      return c.json(await (await resolve()).resetPairing());
    } catch (error) {
      return fail(c, error);
    }
  });
  app.post(`${base}/stop`, async (c) => {
    try {
      await (await resolve()).stop();
      return c.json({ ok: true });
    } catch (error) {
      return fail(c, error);
    }
  });
}

const WEB_AUTH_BASE = "/api/web-auth";

function isPublicWebAuthPath(pathname: string): boolean {
  return pathname.startsWith(`${WEB_AUTH_BASE}/`);
}

async function isPasswordConfigured(passwordAuth: WebPasswordAuth | undefined): Promise<boolean> {
  if (!passwordAuth) return false;
  try {
    return await passwordAuth.isConfigured();
  } catch {
    // 文件损坏：按“已设置”处理，拒绝令牌登录，避免退化为可被重新注册。
    return true;
  }
}

async function readWebAuthSession(c: Context, passwordAuth: WebPasswordAuth | undefined) {
  if (!passwordAuth) return null;
  const raw = parseCookieHeader(c.req.header("cookie")).get(WEB_AUTH_SESSION_COOKIE);
  return passwordAuth.readSession(raw);
}

/**
 * 已设置密码：浏览器只能凭账号密码会话 Cookie 访问；脚本 / 反向代理健康检查仍可用
 * `Authorization: Bearer <token>`（令牌只出现在服务器本机终端与 web.env 里）。
 * 未设置密码：保持原有令牌行为（?token= / Cookie / Bearer）。
 */
async function isRequestAuthenticated(
  c: Context,
  authToken: string | undefined,
  passwordAuth: WebPasswordAuth | undefined,
): Promise<boolean> {
  if (await isPasswordConfigured(passwordAuth)) {
    if (await readWebAuthSession(c, passwordAuth)) return true;
    return Boolean(authToken) && tokensEqual(readBearerToken(c), authToken!);
  }
  if (!authToken) return true;
  return hasValidLiteToken(c, authToken);
}

function hasValidTokenWithoutCookie(c: Context, authToken: string | undefined): boolean {
  if (!authToken) return false;
  const url = new URL(c.req.url);
  return (
    tokensEqual(url.searchParams.get("token"), authToken) ||
    tokensEqual(readBearerToken(c), authToken) ||
    tokensEqual(readCookieToken(c), authToken)
  );
}

function readClientKey(c: Context): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress || "unknown";
}

function isSecureRequest(c: Context): boolean {
  if (new URL(c.req.url).protocol === "https:") return true;
  return c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https";
}

function sessionCookieHeader(c: Context, value: string, maxAgeSeconds: number): string {
  return [
    `${WEB_AUTH_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
    ...(isSecureRequest(c) ? ["Secure"] : []),
  ].join("; ");
}

/** 写操作要求 JSON 请求体，且浏览器 Origin（若有）必须与 Host 一致，防止跨站表单提交。 */
function isTrustedAuthMutation(c: Context): boolean {
  if (!c.req.header("content-type")?.toLowerCase().includes("application/json")) return false;
  const origin = c.req.header("origin")?.trim();
  if (!origin) return true;
  try {
    const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host");
    return Boolean(host) && new URL(origin).host.toLowerCase() === host!.trim().toLowerCase();
  } catch {
    return false;
  }
}

function registerWebPasswordAuthRoutes(
  app: Hono,
  passwordAuth: WebPasswordAuth,
  authToken: string | undefined,
): void {
  app.get(`${WEB_AUTH_BASE}/status`, async (c) => {
    let configured: boolean;
    let broken = false;
    try {
      configured = await passwordAuth.isConfigured();
    } catch {
      configured = true;
      broken = true;
    }
    const session = configured ? await readWebAuthSession(c, passwordAuth) : null;
    const tokenValid = !configured && (authToken ? hasValidTokenWithoutCookie(c, authToken) : true);
    if (tokenValid && authToken && !configured) {
      // 与旧行为一致：首个带 ?token= 的页面请求把令牌写入 Cookie。
      hasValidLiteToken(c, authToken);
    }
    return c.json({
      passwordConfigured: configured,
      authenticated: configured ? Boolean(session) : tokenValid,
      canSetup: !configured && tokenValid,
      ...(session ? { username: session.username } : {}),
      ...(broken ? { error: "账号密码文件损坏，请在服务器上执行 mcode passwd 重新设置" } : {}),
    });
  });

  app.post(`${WEB_AUTH_BASE}/login`, async (c) => {
    if (!isTrustedAuthMutation(c)) return c.json({ error: "Forbidden" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: unknown;
      password?: unknown;
      remember?: unknown;
    };
    if (typeof body.username !== "string" || typeof body.password !== "string") {
      return c.json({ error: "请输入用户名和密码" }, 400);
    }
    let result: Awaited<ReturnType<WebPasswordAuth["verifyLogin"]>>;
    try {
      result = await passwordAuth.verifyLogin(readClientKey(c), body.username, body.password);
    } catch {
      return c.json({ error: "账号密码文件损坏，请在服务器上执行 mcode passwd 重新设置" }, 500);
    }
    if (!result.ok) {
      if (result.reason === "locked") {
        const seconds = Math.ceil((result.retryAfterMs ?? 0) / 1000);
        c.header("Retry-After", String(seconds));
        return c.json({ error: `尝试次数过多，请 ${seconds} 秒后再试`, retryAfterSeconds: seconds }, 429);
      }
      if (result.reason === "unconfigured") return c.json({ error: "尚未设置账号密码" }, 409);
      log("web auth login failed", { client: readClientKey(c) });
      return c.json({ error: "用户名或密码错误" }, 401);
    }
    const cookie = passwordAuth.issueSessionCookieValue(result.file, body.remember === true);
    c.header("Set-Cookie", sessionCookieHeader(c, cookie.value, cookie.maxAgeSeconds));
    return c.json({ ok: true, username: result.file.username });
  });

  app.post(`${WEB_AUTH_BASE}/logout`, (c) => {
    if (!isTrustedAuthMutation(c)) return c.json({ error: "Forbidden" }, 403);
    c.header("Set-Cookie", sessionCookieHeader(c, "", 0));
    return c.json({ ok: true });
  });

  // 创建或修改账号密码：首次设置需要访问令牌；已设置时需要当前会话 + 旧密码。
  app.post(`${WEB_AUTH_BASE}/setup`, async (c) => {
    if (!isTrustedAuthMutation(c)) return c.json({ error: "Forbidden" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: unknown;
      password?: unknown;
      currentPassword?: unknown;
    };
    let configured: boolean;
    try {
      configured = await passwordAuth.isConfigured();
    } catch {
      return c.json({ error: "账号密码文件损坏，请在服务器上执行 mcode passwd 重新设置" }, 500);
    }
    if (configured) {
      const session = await readWebAuthSession(c, passwordAuth);
      if (!session) return c.json({ error: "Unauthorized" }, 401);
      const check = await passwordAuth.verifyLogin(
        readClientKey(c),
        session.username,
        typeof body.currentPassword === "string" ? body.currentPassword : "",
      );
      if (!check.ok) {
        return c.json({ error: check.reason === "locked" ? "尝试次数过多，请稍后再试" : "当前密码错误" }, check.reason === "locked" ? 429 : 401);
      }
    } else if (authToken && !hasValidTokenWithoutCookie(c, authToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const usernameError = validateWebAuthUsername(body.username);
    if (usernameError) return c.json({ error: usernameError }, 400);
    const passwordError = validateWebAuthPassword(body.password);
    if (passwordError) return c.json({ error: passwordError }, 400);
    const file = await passwordAuth.setCredentials(body.username as string, body.password as string);
    log("web auth credentials updated", { username: file.username });
    const cookie = passwordAuth.issueSessionCookieValue(file, false);
    // 设置成功后清掉旧的令牌 Cookie，浏览器从此只凭账号密码会话访问。
    c.header("Set-Cookie", sessionCookieHeader(c, cookie.value, cookie.maxAgeSeconds));
    c.header("Set-Cookie", `${mcodeLiteTokenCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`, {
      append: true,
    });
    return c.json({ ok: true, username: file.username });
  });
}

export function createHttpServer(
  services: ServiceCollection,
  port = 3030,
  options: HttpServerOptions = {},
) {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const hostCapabilities = createHostCapabilityStore();

  const allowedOrigins = parseAllowedOrigins(
    [...(options.allowedOrigins ?? []), readTrimmedEnv("MCODE_SERVER_ALLOWED_ORIGINS") ?? ""].join(
      ",",
    ),
  );
  // Origin 校验必须早于令牌校验和任何 WS 升级，且与是否启用令牌无关：
  // `--no-token` 本机模式恰恰最容易被恶意网页跨站连接。
  app.use("*", async (c, next) => {
    if (isWebSocketUpgrade(c) && !isAllowedWebSocketOrigin(c, allowedOrigins)) {
      log("rejected cross-origin WebSocket upgrade", {
        origin: c.req.header("origin"),
        path: new URL(c.req.url).pathname,
      });
      return c.json({ error: "Forbidden origin" }, 403);
    }
    await next();
  });

  const authToken = options.authToken?.trim();
  const passwordAuth = options.passwordAuth;
  if (passwordAuth) {
    registerWebPasswordAuthRoutes(app, passwordAuth, authToken);
  }
  if (authToken || passwordAuth) {
    app.use("*", async (c, next) => {
      const pathname = new URL(c.req.url).pathname;
      if (!isTokenProtectedPath(pathname) || isPublicWebAuthPath(pathname)) {
        // 静态页面本身不含机密；但设置密码后不能再让 ?token= 把令牌写进 Cookie。
        if (authToken && !(await isPasswordConfigured(passwordAuth))) {
          hasValidLiteToken(c, authToken);
        }
        await next();
        return;
      }
      if (await isRequestAuthenticated(c, authToken, passwordAuth)) {
        await next();
        return;
      }
      return c.json({ error: "Unauthorized" }, 401);
    });
  }

  app.get("/api/server-info", (c) =>
    c.json({
      ...createServerInfo(options),
      // 只在启用时附加，保持 server-info 对旧客户端 / 测试的形状不变。
      ...(options.webRemoteControl ? { webRemoteControl: true } : {}),
      ...(options.passwordAuth ? { passwordAuth: true } : {}),
    }),
  );
  registerWebRemoteControlRoutes(app, options.webRemoteControl);
  app.post("/api/rpc-host-capability", (c) => c.json(hostCapabilities.issue()));

  // 普通 `/ws` 永远是 terminal-client；浏览器/任意客户端设置旧 mode header
  // 都不能再把自己提升为 trusted host。
  app.get(
    "/ws",
    upgradeWebSocket(() => ({
      onOpen(_event, ws) {
        setupChannelServer(
          ws.raw as WebSocket,
          services,
          "web-remote-replayable",
          options.workspaceIdentityMapper,
        );
      },
    })),
  );

  const upgradeTrustedHostWebSocket = upgradeWebSocket(() => ({
    onOpen(_event, ws) {
      setupChannelServer(
        ws.raw as WebSocket,
        services,
        "desktop-continuous",
        options.workspaceIdentityMapper,
        options.topicResourcePeers,
      );
    },
  }));
  app.use("/ws/host", async (c, next) => {
    const capability = c.req.header(MCODE_RPC_HOST_CAPABILITY_HEADER);
    if (!hostCapabilities.consume(capability)) {
      return c.json({ error: "Invalid or expired host capability" }, 401);
    }
    await next();
  });
  app.get("/ws/host", upgradeTrustedHostWebSocket);

  const handleBotCallback = async (c: Context) => {
    const provider = c.req.param("provider") as BotProvider;
    if (!botProviders.includes(provider)) {
      return c.json({ error: `Unsupported provider: ${provider}` }, 400);
    }
    if (provider !== "webhook") {
      return c.json({ error: `Provider ${provider} does not support HTTP callbacks.` }, 400);
    }
    const botsService = services.getOptional(IBotsService);
    if (!botsService) {
      return c.json({ error: "Bots service is not available." }, 503);
    }
    const rawBodyText = await c.req.text().catch(() => "");
    let rawBody: unknown = {};
    if (rawBodyText) {
      try {
        rawBody = JSON.parse(rawBodyText) as unknown;
      } catch {
        rawBody = { payload: rawBodyText };
      }
    }
    const webhookSecret = c.req.header("x-zcode-bot-secret");
    const botId = c.req.param("botId");
    const result = await botsService.handleProviderCallbackResponse(provider, {
      ...(typeof rawBody === "object" && rawBody !== null ? rawBody : { payload: rawBody }),
      rawBody: rawBodyText,
      ...(botId ? { botId } : {}),
      ...(webhookSecret ? { webhookSecret } : {}),
    });
    const responseBody = result.responseBody ?? { ok: result.ok, replies: result.replies };
    if (result.status === 400) {
      return c.json(responseBody, 400);
    }
    if (result.status === 401) {
      return c.json(responseBody, 401);
    }
    if (result.status === 503) {
      // Bugfix：Bot 业务失败必须把可重试状态透传给 HTTP provider；返回 200 会让
      // webhook/网关误以为消息已消费，效果与提前提交 Telegram offset 相同。
      return c.json(responseBody, 503);
    }
    return c.json(responseBody, 200);
  };

const execFileAsync = promisify(execFile);
const WEB_UPDATE_RESTART_EXIT_CODE = 75;
const WEB_UPDATE_MANIFEST_BASES = [
  "https://mcode.hjh.im/download/latest",
  "https://github.com/MAXHONG/mcode/releases/latest/download",
] as const;

function compareWebUpdateSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function registerWebSelfUpdateRoutes(app: Hono): void {
  const enabled = process.env.MCODE_WEB_UPGRADE_ENABLED === "1";
  const installDir =
    process.env.MCODE_DIST_HOME?.trim() || join(process.env.HOME?.trim() || homedir(), ".mcode", "runtime");
  let state: UpdateStatePayload = { kind: "idle", enabled };
  let lastCheckedAt = 0;
  let pendingManifest: { base: string; version: string; tarball: string; sha256?: string } | null =
    null;
  let applyInFlight: Promise<void> | null = null;

  const refreshManifest = async (force: boolean): Promise<void> => {
    if (!enabled) return;
    if (state.kind === "download-progress" || state.kind === "update-downloaded") return;
    if (!force && Date.now() - lastCheckedAt < 60_000) return;
    lastCheckedAt = Date.now();
    const customBase = process.env.MCODE_DIST_BASE_URL?.trim();
    const bases = customBase ? [customBase.replace(/\/+$/, "")] : [...WEB_UPDATE_MANIFEST_BASES];
    for (const base of bases) {
      try {
        const res = await fetch(`${base}/latest.json`, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok) continue;
        const data = (await res.json()) as { version?: unknown; tarball?: unknown; sha256?: unknown };
        const latestVersion = typeof data.version === "string" ? data.version.trim() : "";
        const tarball = typeof data.tarball === "string" ? data.tarball.trim() : "";
        const sha256 = typeof data.sha256 === "string" ? data.sha256.trim().toLowerCase() : undefined;
        if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u.test(latestVersion) || !tarball || tarball.includes("/")) {
          continue;
        }
        if (compareWebUpdateSemver(latestVersion, MCODE_VERSION) > 0) {
          pendingManifest = { base, version: latestVersion, tarball, sha256 };
          state = { kind: "update-available", enabled: true, version: latestVersion };
        } else {
          pendingManifest = null;
          state = { kind: "idle", enabled: true };
        }
        return;
      } catch {
        // 尝试下一个镜像源
      }
    }
  };

  const applyPendingUpdate = async (): Promise<void> => {
    if (!pendingManifest) await refreshManifest(true);
    const target = pendingManifest;
    if (!target) {
      state = { kind: "idle", enabled: true };
      return;
    }
    if (!target.sha256) {
      throw new Error("Release manifest is missing sha256 checksum; refusing unverified Web update.");
    }
    const isFlat = /\/(releases\/download|releases\/latest\/download|download\/latest)$/u.test(target.base);
    const archiveUrl = isFlat
      ? `${target.base}/${target.tarball}`
      : `${target.base}/releases/${target.version}/${target.tarball}`;

    state = { kind: "download-progress", enabled: true, version: target.version, progress: "0%" };
    const res = await fetch(archiveUrl, { signal: AbortSignal.timeout(180_000) });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download update archive (${res.status})`);
    }
    const totalBytes = Number(res.headers.get("content-length")) || 0;
    const chunks: Uint8Array[] = [];
    let transferredBytes = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        transferredBytes += value.byteLength;
        const pct = totalBytes > 0 ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100)) : 50;
        state = {
          kind: "download-progress",
          enabled: true,
          version: target.version,
          progress: `${pct}%`,
          transferredBytes,
          ...(totalBytes > 0 ? { totalBytes } : {}),
        };
      }
    }
    const bytes = Buffer.concat(chunks);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== target.sha256) {
      throw new Error(`SHA-256 mismatch for ${target.tarball}`);
    }

    const releasesDir = join(installDir, "releases");
    const targetDir = join(releasesDir, target.version);
    const stageDir = `${targetDir}.new-${process.pid}`;
    const archivePath = join(tmpdir(), `mcode-web-update-${process.pid}-${target.tarball}`);
    try {
      await mkdir(releasesDir, { recursive: true });
      await writeFile(archivePath, bytes);
      await rm(stageDir, { recursive: true, force: true });
      await mkdir(stageDir, { recursive: true });
      await execFileAsync("tar", ["-xzf", archivePath, "-C", stageDir]);
      const extracted = join(stageDir, "mcode");
      await access(join(extracted, "bin", "mcode.mjs"));
      await rm(targetDir, { recursive: true, force: true });
      await rename(extracted, targetDir);
      const currentLink = join(installDir, "current");
      const tempLink = `${currentLink}.tmp-${process.pid}`;
      await rm(tempLink, { force: true });
      await symlink(targetDir, tempLink);
      await rename(tempLink, currentLink);
      state = { kind: "update-downloaded", enabled: true, version: target.version };
    } finally {
      await rm(archivePath, { force: true }).catch(() => undefined);
      await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  app.get("/api/web-update/status", async (c) => {
    const force = c.req.query("check") === "1";
    await refreshManifest(force);
    return c.json({ currentVersion: MCODE_VERSION, state });
  });

  app.post("/api/web-update/apply", async (c) => {
    if (!enabled) {
      return c.json({ error: "Web self-update is only available in the Mcode CLI/Web distribution." }, 400);
    }
    if (!applyInFlight && state.kind !== "update-downloaded") {
      applyInFlight = applyPendingUpdate()
        .catch((err) => {
          log("web self-update failed", err instanceof Error ? err.message : String(err));
          state = pendingManifest
            ? { kind: "update-available", enabled: true, version: pendingManifest.version }
            : { kind: "idle", enabled: true };
        })
        .finally(() => {
          applyInFlight = null;
        });
    }
    return c.json({ ok: true, state });
  });

  app.post("/api/web-update/restart", (c) => {
    if (!enabled || state.kind !== "update-downloaded") {
      return c.json({ error: "No downloaded update is ready to apply." }, 400);
    }
    setTimeout(() => {
      process.exit(WEB_UPDATE_RESTART_EXIT_CODE);
    }, 300).unref();
    return c.json({ ok: true, restarting: true, version: state.version });
  });
}

  app.post("/api/bots/:provider", handleBotCallback);
  app.post("/api/bots/:provider/:botId", handleBotCallback);
  registerWebSelfUpdateRoutes(app);

  // Bug 原因：旧 `/api/connect-remote` + `/ws/remote/:id` 会在 Server 内另起临时 stdio
  // runtime，绕过 R3 的 Window Host → Source Server attachment 主链；两个入口必须一起不可达。

  if (options.staticRoot?.trim()) {
    const staticRoot = options.staticRoot.trim();
    app.get("*", async (c) => {
      const pathname = new URL(c.req.url).pathname;
      const filePath = await resolveStaticFile(staticRoot, pathname, options.spaFallback ?? true);
      if (!filePath) {
        return c.notFound();
      }
      return c.body(await readFile(filePath), 200, {
        "Cache-Control": filePath.endsWith("index.html")
          ? "no-cache"
          : "public, max-age=31536000, immutable",
        "Content-Type": staticContentType(filePath),
      });
    });
  }

  const server = serve({ fetch: app.fetch, hostname: options.host, port }, () => {
    const address = server.address();
    const listenPort = typeof address === "object" && address ? address.port : port;
    const listenHost = options.host?.trim() || "localhost";
    log(`http://${listenHost}:${listenPort}`);
  });

  injectWebSocket(server);

  return server;
}
