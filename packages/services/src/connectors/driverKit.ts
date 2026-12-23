import { isIP } from "node:net";
import { ConnectorError } from "@mcode/shared";

/** 驱动共用的小工具：限速、读取响应、下载附件、生成表格。都不认识具体产品。 */

export type RequestPriority = "interactive" | "background";

export interface RequestPacer {
  /** 排队到允许的时刻再执行；用户在等的请求先走。 */
  run<T>(priority: RequestPriority, signal: AbortSignal, task: () => Promise<T>): Promise<T>;
}

interface Waiting {
  priority: RequestPriority;
  start(): void;
}

/** 按“同时几个、两次开始至少隔多久”限速。平台说要等时由驱动自己抛 rate-limited。 */
export function createRequestPacer(options: {
  concurrency: number;
  intervalMs: number;
}): RequestPacer {
  const waiting: Waiting[] = [];
  let running = 0;
  let nextStartAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const pump = () => {
    if (timer || running >= options.concurrency || waiting.length === 0) return;
    const delay = nextStartAt - Date.now();
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = null;
        pump();
      }, delay);
      return;
    }
    const interactive = waiting.findIndex((item) => item.priority === "interactive");
    const [next] = waiting.splice(Math.max(interactive, 0), 1);
    running++;
    nextStartAt = Date.now() + options.intervalMs;
    next?.start();
    pump();
  };

  return {
    async run(priority, signal, task) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const item: Waiting = {
          priority,
          start: () => {
            signal.removeEventListener("abort", cancel);
            resolve();
          },
        };
        const cancel = () => {
          const index = waiting.indexOf(item);
          if (index === -1) return;
          waiting.splice(index, 1);
          reject(signal.reason);
        };
        signal.addEventListener("abort", cancel, { once: true });
        waiting.push(item);
        pump();
      });
      try {
        return await task();
      } finally {
        running--;
        pump();
      }
    },
  };
}

/** 可中止的等待。 */
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/**
 * 发一次请求并读完响应体。连不上、超时抛 offline；超过上限抛 document-too-large；
 * 调用方自己取消时抛出 signal 的原因。状态码由调用方判断。
 */
export async function requestBytes(
  fetchImpl: typeof fetch,
  url: string,
  init: Omit<RequestInit, "signal"> & {
    signal: AbortSignal;
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<{ status: number; headers: Headers; body: Uint8Array }> {
  const { signal, timeoutMs, maxBytes, ...rest } = init;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const response = await fetchImpl(url, { redirect: "error", ...rest, signal: deadline });
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await response.body?.cancel();
      throw new ConnectorError("document-too-large");
    }
    return {
      status: response.status,
      headers: response.headers,
      body: await readLimited(response, maxBytes),
    };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError("offline");
  }
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new ConnectorError("document-too-large");
    chunks.push(chunk);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** 解析 JSON 对象；不是对象时按平台接口变了处理，不带原文。 */
export function parseJsonObject(body: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // 与下面同样处理：网关错误页、截断的响应都读不出对象。
  }
  throw new ConnectorError("platform-changed");
}

const MAX_REDIRECTS = 3;

/**
 * 下载平台给出的附件地址。地址来自外部，因此只允许公网 https，逐跳检查，并且不带任何令牌。
 */
export async function downloadAttachment(
  fetchImpl: typeof fetch,
  url: string,
  options: { signal: AbortSignal; timeoutMs: number; maxBytes: number },
): Promise<Uint8Array> {
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isPublicHttpsUrl(target)) throw new ConnectorError("platform-failed");
    const response = await requestBytes(fetchImpl, target, { ...options, redirect: "manual" });
    if (response.status >= 200 && response.status < 300) return response.body;
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) {
      throw new ConnectorError(response.status === 404 ? "document-removed" : "platform-failed");
    }
    target = new URL(location, target).href;
  }
  throw new ConnectorError("platform-failed");
}

export function isPublicHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (host === "localhost" || /\.(?:localhost|local|internal|lan|home\.arpa)$/u.test(host)) {
    return false;
  }
  // 平台的下载地址都是域名；直接给出 IP 的一律不下载，不必逐段判断内网范围。
  return isIP(host) === 0 && host.includes(".");
}

/** 拼成标准 Markdown 表格；第一行是表头。单元格里的竖线、反斜杠转义，换行写成 <br>。 */
export function markdownTable(rows: ReadonlyArray<readonly string[]>): string {
  const width = Math.max(1, ...rows.map((row) => row.length));
  const line = (cells: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, index) => markdownCell(cells[index] ?? "")).join(" | ")} |`;
  const [header = [], ...body] = rows;
  const divider = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [line(header), divider, ...body.map(line)].join("\n");
}

function markdownCell(value: string): string {
  return value
    .trim()
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r\n?|\n/gu, "<br>");
}

/** 毫秒时间换成表格里的写法：整天只写日期，否则带时分。时区无效时按北京时间。 */
export function formatSheetDate(milliseconds: number, timeZone = "Asia/Shanghai"): string {
  if (!Number.isFinite(milliseconds) || Math.abs(milliseconds) > 8.64e15) return "";
  const parts = Object.fromEntries(
    dateFormatter(timeZone)
      .formatToParts(milliseconds)
      .map((part) => [part.type, part.value]),
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  return time === "00:00" ? day : `${day} ${time}`;
}

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  const options = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "Asia/Shanghai" });
  }
}
