import type { ConnectorContext } from "./contract.js";
import { ConnectorError } from "./connectorError.js";
import { writeHandoff } from "./files.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 4 * 60_000;
const DOWNLOAD_IDLE_MS = 30_000;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_REDIRECTS = 5;
/** 跳到别的源时只带这些请求头，令牌、Cookie 和自定义的密钥头都不带。 */
const HEADERS_FOR_OTHER_ORIGINS = ["accept", "accept-language", "content-type", "user-agent"];

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  signal: AbortSignal;
  /** 从发出到读完的总时限，默认 60 秒；下载文件默认 4 分钟。 */
  timeoutMs?: number;
  /** 解压之后的上限，默认 16 MB；下载文件默认 100 MB。超过时抛 document-too-large。 */
  maxBytes?: number;
  /**
   * 默认只跟随同一个源（协议、主机、端口都相同）的重定向。允许跳到别的源时，请求头里的令牌
   * 不会带过去；https 任何时候都不会降到 http。
   */
  allowRedirect?: (from: URL, to: URL) => boolean;
}

export interface HttpResult {
  status: number;
  headers: Headers;
  /** 跟随重定向之后的地址。 */
  url: string;
  /** 下载成功时为空；失败时是错误页的开头，用来判断原因，不要显示或记日志。 */
  body: Uint8Array;
}

export interface DownloadResult extends HttpResult {
  /** 可以直接放进 open 的返回值；不是 2xx 时为 null。 */
  path: string | null;
  sizeBytes: number;
}

type Fetch = typeof fetch;

/**
 * 发一次请求并把响应读进内存。连不上、超时抛 offline；429，以及带 Retry-After 的 503 抛
 * rate-limited；其他状态码由调用方判断。
 */
export async function request(
  fetchImpl: Fetch,
  url: string,
  options: RequestOptions,
): Promise<HttpResult> {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return guarded(options.signal, async () => {
    const { response, finalUrl } = await send(fetchImpl, url, options, deadline);
    const body = await readAll(response, options.maxBytes ?? DEFAULT_MAX_BYTES);
    return { status: response.status, headers: response.headers, url: finalUrl, body };
  });
}

/** 边下载边写到私有目录，不占内存。30 秒没有新数据按断网处理，不等到总时限。 */
export async function downloadFile(
  context: Pick<ConnectorContext, "fetch" | "directory">,
  url: string,
  options: RequestOptions,
): Promise<DownloadResult> {
  const stalled = new AbortController();
  const idle = setTimeout(() => stalled.abort(new Error("no data")), DOWNLOAD_IDLE_MS);
  const deadline = AbortSignal.any([
    stalled.signal,
    AbortSignal.timeout(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS),
  ]);
  try {
    return await guarded(options.signal, async () => {
      const { response, finalUrl } = await send(context.fetch, url, options, deadline);
      const facts = { status: response.status, headers: response.headers, url: finalUrl };
      if (!response.ok) {
        const body = await readStart(response, MAX_ERROR_BODY_BYTES);
        return { ...facts, body, path: null, sizeBytes: 0 };
      }
      const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
      await assertDeclaredSize(response, maxBytes);
      const chunks = watched(bodyOf(response), () => idle.refresh());
      const file = await writeHandoff(context.directory, chunks, {
        maxBytes,
        signal: options.signal,
      });
      return { ...facts, body: new Uint8Array(), ...file };
    });
  } finally {
    clearTimeout(idle);
  }
}

/** 平台说要等到什么时候，毫秒时间戳；没有说或看不懂时为 undefined。 */
export function retryAfter(headers: Headers, now = Date.now()): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const at = /^\d+$/u.test(value) ? now + Number(value) * 1_000 : Date.parse(value);
  return Number.isFinite(at) ? Math.max(at, now) : undefined;
}

async function send(
  fetchImpl: Fetch,
  start: string,
  options: RequestOptions,
  deadline: AbortSignal,
): Promise<{ response: Response; finalUrl: string }> {
  const signal = AbortSignal.any([options.signal, deadline]);
  let url = new URL(start);
  let { method = "GET", headers = {}, body } = options;
  for (let hop = 0; ; hop++) {
    const response = await fetchImpl(url.href, {
      method,
      headers,
      body,
      signal,
      redirect: "manual",
    });
    const retryAt = retryAfter(response.headers);
    if (response.status === 429 || (response.status === 503 && retryAt !== undefined)) {
      await response.body?.cancel();
      throw new ConnectorError("rate-limited", { retryAt });
    }
    const location = isRedirect(response.status) ? response.headers.get("location") : null;
    if (!location) return { response, finalUrl: url.href };
    await response.body?.cancel();
    const next = URL.canParse(location, url.href) ? new URL(location, url) : null;
    if (!next || hop === MAX_REDIRECTS || !mayFollow(url, next, options.allowRedirect)) {
      // 目标地址不放进错误：里面可能有一次性的登录参数。
      throw new ConnectorError("platform-failed", { cause: new RedirectRefused(next) });
    }
    if (next.origin !== url.origin) headers = withoutCredentials(headers);
    if (becomesGet(response.status, method)) {
      method = "GET";
      body = undefined;
    }
    url = next;
  }
}

/** 重定向没有跟过去时的 cause；登录时可以据此告诉用户该填哪个地址。 */
export class RedirectRefused extends Error {
  constructor(readonly target: URL | null) {
    super("redirect refused");
    this.name = "RedirectRefused";
  }
}

function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

function mayFollow(from: URL, to: URL, allow: RequestOptions["allowRedirect"]): boolean {
  if (to.origin === from.origin) return true;
  if (to.protocol !== "https:" && !(from.protocol === "http:" && to.protocol === "http:"))
    return false;
  return allow?.(from, to) ?? false;
}

/** 和浏览器相同：303 以及 POST 遇到的 301、302 改用 GET；PROPFIND 等方法保持不变。 */
function becomesGet(status: number, method: string): boolean {
  if (status === 303) return method !== "HEAD";
  return (status === 301 || status === 302) && method === "POST";
}

function withoutCredentials(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) =>
      HEADERS_FOR_OTHER_ORIGINS.includes(name.toLowerCase()),
    ),
  );
}

/** 网络层的失败统一成 offline；调用方自己取消时抛出它给的原因。 */
async function guarded<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  try {
    signal.throwIfAborted();
    return await run();
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ConnectorError) throw error;
    if (isLocalFailure(error)) throw error;
    throw new ConnectorError("offline", { cause: error });
  }
}

/** 磁盘满、目录不可写不是断网，要原样报出来。网络错误由 fetch 包在 TypeError 里，不带 syscall。 */
function isLocalFailure(error: unknown): boolean {
  return error instanceof Error && "syscall" in error;
}

async function assertDeclaredSize(response: Response, maxBytes: number): Promise<void> {
  if (Number(response.headers.get("content-length") ?? 0) <= maxBytes) return;
  await response.body?.cancel();
  throw new ConnectorError("document-too-large");
}

async function readAll(response: Response, maxBytes: number): Promise<Uint8Array> {
  await assertDeclaredSize(response, maxBytes);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of bodyOf(response)) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new ConnectorError("document-too-large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readStart(response: Response, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of bodyOf(response)) {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size >= maxBytes) break;
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

async function* bodyOf(response: Response): AsyncGenerator<Uint8Array, void, undefined> {
  if (response.body) yield* response.body as unknown as AsyncIterable<Uint8Array>;
}

async function* watched(
  chunks: AsyncIterable<Uint8Array>,
  onChunk: () => void,
): AsyncGenerator<Uint8Array, void, undefined> {
  for await (const chunk of chunks) {
    onChunk();
    yield chunk;
  }
}
