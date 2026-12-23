import type { Logger, LogContext } from "@mcode/contracts";
import { sanitizeModelNetworkHeaders } from "./runner-network-headers.js";

export function sanitizeModelIODebugRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const request = sanitizeModelIOSectionHeaders(asRecord(record.request));
  const response = sanitizeModelIOSectionHeaders(asRecord(record.response));
  return redactModelIOImageAndVideoData({
    ...record,
    ...(request ? { request } : {}),
    ...(response ? { response } : {}),
  }) as Record<string, unknown>;
}

function sanitizeModelIOSectionHeaders(
  section: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!section || !Object.hasOwn(section, "headers")) {
    return section;
  }
  return {
    ...section,
    headers: sanitizeModelNetworkHeaders(section.headers),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// 内部 dataUrl、AI SDK image/file 与 provider wire 的媒体键名不同，
// 分散在调用方脱敏会遗漏 image/video 形态；统一在 model-I/O 落盘边界递归处理。
function redactModelIOImageAndVideoData(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactModelIOImageAndVideoData(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const rawDataMediaType =
    record.type === "base64" && typeof record.media_type === "string"
      ? record.media_type
      : (record.type === "file" || record.type === "image") && typeof record.mediaType === "string"
        ? record.mediaType
        : undefined;
  const rawDataKey = record.type === "image" ? "image" : "data";
  const isRawImageOrVideo = isImageOrVideoMimeType(rawDataMediaType);
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    if (typeof child === "string") {
      const dataUrlMimeType = readDataUrlMimeType(child);
      if (isImageOrVideoMimeType(dataUrlMimeType)) {
        result[key] = `[${key} omitted from model-io: ${dataUrlMimeType}, ${child.length} chars]`;
        continue;
      }
      if (key === rawDataKey && isRawImageOrVideo) {
        result[key] = `[${key} omitted from model-io: ${rawDataMediaType}, ${child.length} chars]`;
        continue;
      }
    }
    result[key] = redactModelIOImageAndVideoData(child);
  }
  return result;
}

function readDataUrlMimeType(dataUrl: string): string {
  const match = /^data:([^;,]+)[;,]/.exec(dataUrl);
  return match?.[1] ?? "unknown";
}

function isImageOrVideoMimeType(mimeType: string | undefined): boolean {
  // MIME type 大小写不敏感，直接比较会让非规范大小写绕过日志脱敏。
  const normalized = mimeType?.trim().toLowerCase();
  return normalized?.startsWith("image/") === true || normalized?.startsWith("video/") === true;
}

/**
 * 请求带有不能留在本机日志和遥测里的内容，例如资料库里的公司文档。
 * 与 `skipTranscript` 分开：项目记忆的请求只是不留请求记录，报错原文仍要保留以便排查。
 */
export function isPrivateRequest(request: { metadata?: Record<string, unknown> }): boolean {
  return request.metadata?.withholdErrorText === true;
}

const ERROR_TEXT_FIELDS: ReadonlySet<string> = new Set([
  "errorMessage",
  "providerMessage",
  "statusMessage",
]);
const MAX_DEPTH = 4;

function scrub(value: unknown, depth = 0): unknown {
  if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      ERROR_TEXT_FIELDS.has(key) && item !== undefined ? "[withheld]" : scrub(item, depth + 1),
    ]),
  );
}

/**
 * 服务商的报错可能原样带回请求正文，AI SDK 的解析错误会带上回答片段。
 * 这类请求的日志只留原因、状态码和错误类型，不留报错原文和堆栈（堆栈首行就是报错原文）。
 */
export function withoutErrorText(logger: Logger): Logger {
  const context = (value?: LogContext) => scrub(value) as LogContext | undefined;
  return {
    child: (value) => withoutErrorText(logger.child(scrub(value) as LogContext)),
    debug: (message, value) => logger.debug(message, context(value)),
    info: (message, value) => logger.info(message, context(value)),
    warn: (message, value) => logger.warn(message, context(value)),
    error: (message, error, value) =>
      logger.error(message, undefined, { ...context(value), errorName: error?.name }),
  };
}
