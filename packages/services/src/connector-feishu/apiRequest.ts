import type { ConnectorIssueCode } from "@mcode/shared";
import { requestBytes } from "#src/connectors/driverKit.js";
import {
  FeishuApiError,
  failureKind,
  nextQuotaReset,
  readJson,
  traceOf,
  type FeishuResponse,
} from "./apiErrors.js";
import { fieldsOf, type Fields } from "./payload.js";
import type { FeishuRoute } from "./routes.js";

export interface HttpRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** 从 /open-apis 之后开始；里面的 id 要先编码。 */
  path: string;
  /** 数组表示同一个参数名写多次。 */
  query?: Readonly<Record<string, string | number | readonly string[] | null>>;
  body?: unknown;
  /** 默认 30 秒。 */
  timeoutMs?: number;
}

/** 会按规则重试的请求。改文档的另有 writeRoutes.ts 里的名单，不从这里发。 */
export interface ApiRequest extends HttpRequest {
  /** 限速和日志用的接口名。 */
  route: FeishuRoute;
  method?: "GET" | "POST";
}

const JSON_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 32 * 1024 * 1024;

export interface ApiTarget {
  fetch: typeof fetch;
  now(): number;
  /** 业务接口的来源地址。 */
  open: string;
  accessToken: string;
}

/** 发一次业务请求，返回 data。不限速、不重试；令牌被拒绝时抛 signed-out，由调用方换新的再试。 */
export async function requestData(
  target: ApiTarget,
  request: HttpRequest,
  signal: AbortSignal,
): Promise<Fields> {
  const timeoutMs = request.timeoutMs ?? JSON_TIMEOUT_MS;
  const response = await send(target, request, signal, timeoutMs, MAX_JSON_BYTES);
  const payload = readJson(response);
  // 先看 code，不看状态码：同一种失败在不同接口里有的是 200，有的是 400。
  if (payload.code !== 0) throw failureOf(payload, response, target.now());
  return fieldsOf(payload.data);
}

/** 下载文件。成功时是原始内容，失败时才是 JSON。 */
export async function requestFile(
  target: ApiTarget,
  request: ApiRequest,
  signal: AbortSignal,
  limits: { timeoutMs: number; maxBytes: number },
): Promise<Uint8Array> {
  const response = await send(target, request, signal, limits.timeoutMs, limits.maxBytes);
  if (response.status >= 200 && response.status < 300) return response.body;
  throw failureOf(readJson(response), response, target.now());
}

function send(
  target: ApiTarget,
  request: HttpRequest,
  signal: AbortSignal,
  timeoutMs: number,
  maxBytes: number,
): Promise<FeishuResponse> {
  const url = new URL(`${target.open}/open-apis${request.path}`);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== null) url.searchParams.append(key, String(item));
    }
  }
  return requestBytes(target.fetch, url.href, {
    method: request.method ?? "GET",
    headers: {
      authorization: `Bearer ${target.accessToken}`,
      ...(request.body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }),
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    signal,
    timeoutMs,
    maxBytes,
  });
}

function failureOf(payload: Fields, response: FeishuResponse, now: number): FeishuApiError {
  const { status, headers } = response;
  const code = typeof payload.code === "number" ? payload.code : 0;
  const details = isFields(payload.error) ? payload.error : {};
  const extra = traceOf(headers, details.log_id);
  // 平台的失败都带 code；没有的话，除了限流和网关故障，就是返回的形状变了。
  const recognizable = code !== 0 || status === 429 || status >= 500;
  const kind = recognizable ? failureKind(code, status) : "platform-changed";
  const needed = code === MESSAGE_FORBIDDEN ? neededMessageScope(payload.msg) : null;
  if (needed)
    return new FeishuApiError("permission-missing", code, false, { ...extra, detail: needed });
  switch (kind) {
    case "token-invalid":
      return new FeishuApiError("signed-out", code, false, extra);
    case "transient":
      return new FeishuApiError("platform-failed", code, true, extra);
    case "rate-limited": {
      const wait = retryAfterMs(headers);
      const retryAt = wait === null ? {} : { retryAt: now + wait };
      return new FeishuApiError(kind, code, false, { ...extra, ...retryAt });
    }
    case "quota-exceeded":
      return new FeishuApiError(kind, code, false, { ...extra, retryAt: nextQuotaReset(now) });
    case "permission-missing":
      return new FeishuApiError(kind, code, false, { ...extra, ...neededScopes(details) });
    default:
      return new FeishuApiError(kind, code, false, { ...extra, ...codeDetail(kind, code) });
  }
}

/** 消息接口用同一个错误码表示“看不到这个会话”和“缺权限”，只有后一种在说明里带权限名。 */
const MESSAGE_FORBIDDEN = 230027;

function neededMessageScope(message: unknown): string | null {
  if (typeof message !== "string") return null;
  return /need scope:\s*([\w:.-]{1,80})/u.exec(message)?.[1] ?? null;
}

/** 还要等多久；平台没说时为 null。 */
function retryAfterMs(headers: Headers): number | null {
  const seconds = headers.get("x-ogw-ratelimit-reset") ?? headers.get("retry-after");
  return seconds && /^\d{1,6}$/u.test(seconds) ? Number(seconds) * 1000 : null;
}

/** 缺的权限名；平台列出的是“任选一个即可”，只取像权限名的，最多三个。 */
function neededScopes(details: Fields): { detail?: string } {
  const violations = Array.isArray(details.permission_violations)
    ? details.permission_violations
    : [];
  const names = violations
    .map((item) => (isFields(item) ? item.subject : null))
    .filter((name): name is string => typeof name === "string" && /^[\w:.-]{1,80}$/u.test(name));
  return names.length > 0 ? { detail: names.slice(0, 3).join(" ") } : {};
}

function codeDetail(kind: ConnectorIssueCode, code: number): { detail?: string } {
  return kind === "platform-failed" ? { detail: String(code) } : {};
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
