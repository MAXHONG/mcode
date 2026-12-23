import type { FetchLike } from "@modelcontextprotocol/client";
import { requestBytes } from "../connectors/driverKit.js";
import { ToolFailure } from "./failures.js";

const REQUEST_TIMEOUT_MS = 30_000;

/** 官方命令行也以 10 MB 为界；超过就如实报“太大”，不截断后当完整内容用。 */
const MAX_REPLY_BYTES = 10 * 1024 * 1024;

/** SDK 只用得到这几个响应头。 */
const KEPT_HEADERS = ["content-type", "mcp-session-id", "www-authenticate"];

/**
 * 给 MCP 和 OAuth 请求加上时限、大小上限和取消，并先处理限流和服务器错误：
 * SDK 抛出的错误不带 Retry-After，而且会带上响应原文。
 */
export function createBoundedFetch(
  fetchImpl: typeof fetch,
  currentSignal: () => AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): FetchLike {
  return async (url, init = {}) => {
    const signals = [currentSignal(), ...(init.signal ? [init.signal] : [])];
    const { status, headers, body } = await requestBytes(fetchImpl, String(url), {
      ...init,
      signal: AbortSignal.any(signals),
      timeoutMs,
      maxBytes: MAX_REPLY_BYTES,
    });
    if (status === 429) {
      throw new ToolFailure("rate-limited", "throttled", { retryAfterMs: retryAfterMs(headers) });
    }
    if (status >= 500) throw new ToolFailure("platform-failed", "transient");
    const kept = new Headers();
    for (const name of KEPT_HEADERS) {
      const value = headers.get(name);
      if (value !== null) kept.set(name, value);
    }
    return new Response(body.byteLength > 0 ? Buffer.from(body) : null, { status, headers: kept });
  };
}

function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const ms = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

const MAX_EVENT_CHARS = MAX_REPLY_BYTES;

/**
 * 应答是事件流时只取那一条 JSON-RPC 回复，改成普通 JSON。SDK 遇到断流只会一直等到超时，
 * 平台也可能发完回复后不关闭连接。
 */
export function singleReply(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    const type = response.headers.get("content-type") ?? "";
    if (!response.body || !/^text\/event-stream\b/iu.test(type)) return response;
    const headers = new Headers(response.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    return new Response(response.body.pipeThrough(firstReply()), {
      status: response.status,
      headers,
    });
  };
}

function firstReply(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let pending = "";
  let searched = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      for (;;) {
        const boundary = /\r\n\r\n|\n\n|\r\r/gu;
        boundary.lastIndex = searched;
        const end = boundary.exec(pending);
        if (!end) break;
        const reply = replyOf(pending.slice(0, end.index));
        if (reply !== null) {
          controller.enqueue(new TextEncoder().encode(reply));
          controller.terminate();
          return;
        }
        pending = pending.slice(boundary.lastIndex);
        searched = 0;
      }
      searched = Math.max(0, pending.length - 3);
      if (pending.length > MAX_EVENT_CHARS) {
        controller.error(new ToolFailure("document-too-large", "final"));
      }
    },
    flush(controller) {
      const reply = replyOf(pending);
      if (reply === null) controller.error(new ToolFailure("offline", "transient"));
      else controller.enqueue(new TextEncoder().encode(reply));
    },
  });
}

/** 事件里是 JSON-RPC 的结果或错误时返回原文；进度和通知返回 null。 */
function replyOf(event: string): string | null {
  const data = event
    .split(/\r\n|\n|\r/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /u, ""))
    .join("\n");
  if (!data) return null;
  try {
    const message: unknown = JSON.parse(data);
    const isReply =
      typeof message === "object" &&
      message !== null &&
      "id" in message &&
      ("result" in message || "error" in message);
    return isReply ? data : null;
  } catch {
    return null;
  }
}
