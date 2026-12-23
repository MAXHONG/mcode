import { classifyFailure, type PlatformFailure, ToolFailure } from "./failures.js";
import { isObject, type JsonObject } from "./shape.js";

/**
 * 取出工具返回的 JSON。钉钉的业务失败也是 HTTP 200，真正的结果在 content[0].text 里，
 * 只看状态码会把“没有权限”“限流”当成空结果。
 */
export function readToolResult(raw: unknown, targeted: boolean): JsonObject {
  if (!isObject(raw)) throw new ToolFailure("platform-changed", "final");
  const body = resultBody(raw);
  if (!body) {
    if (raw.isError !== true) throw new ToolFailure("platform-changed", "final");
    throw classifyFailure({ code: "", message: firstText(raw), retryable: false }, targeted);
  }
  if (raw.isError === true || isFailure(body)) throw classifyFailure(describe(body), targeted);
  return body;
}

function resultBody(raw: JsonObject): JsonObject | null {
  if (isObject(raw.content)) return raw.content;
  if (isObject(raw.structuredContent)) return raw.structuredContent;
  if (!Array.isArray(raw.content)) return null;
  for (const block of raw.content) {
    if (!isObject(block) || typeof block.text !== "string") continue;
    try {
      const value: unknown = JSON.parse(block.text);
      if (isObject(value)) return value;
    } catch {
      // 不是 JSON 的文字块（提示语、维护页）不是结果，继续看下一块。
    }
  }
  return null;
}

function firstText(raw: JsonObject): string {
  const blocks = Array.isArray(raw.content) ? raw.content : [];
  const block = blocks.find((item) => isObject(item) && typeof item.text === "string");
  return isObject(block) && typeof block.text === "string" ? block.text : "";
}

const CODE_KEYS = ["errorCode", "error_code", "errcode", "err_code", "code"] as const;
const MESSAGE_KEYS = [
  "errorMsg",
  "errorMessage",
  "error_message",
  "errmsg",
  "message",
  "summary",
] as const;
const TRACE_KEYS = ["logId", "traceId", "trace_id", "requestId"] as const;

/** 各服务表示失败的写法不一样，任何一种成立都算失败。 */
function isFailure(body: JsonObject): boolean {
  if (typeof body.error === "string" ? body.error.trim() : hasEntries(body.error)) return true;
  if (typeof body.status === "string" && body.status.trim().toLowerCase() === "error") return true;
  if (CODE_KEYS.some((key) => failureCode(body[key]) !== null)) return true;
  return String(body.success).toLowerCase() === "false";
}

function hasEntries(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : isObject(value) && Object.keys(value).length > 0;
}

function failureCode(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const code = String(value).trim();
  return /^(?:0|ok|success|succeed)?$/iu.test(code) ? null : code;
}

function describe(body: JsonObject): PlatformFailure {
  const nested = isObject(body.error) ? body.error : {};
  const pick = (keys: readonly string[]) => {
    for (const source of [body, nested]) {
      for (const key of keys) {
        const value = source[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    }
    return "";
  };
  const code =
    [body, nested]
      .flatMap((source) => CODE_KEYS.map((key) => failureCode(source[key])))
      .find((value) => value !== null) ?? "";
  const message =
    (typeof nested.message === "string" && nested.message) ||
    (typeof body.error === "string" && body.error) ||
    pick(MESSAGE_KEYS);
  const traceId = pick(TRACE_KEYS);
  return {
    code,
    message,
    retryable: nested.retryable === true,
    ...(/^[\w.-]{1,128}$/u.test(traceId) ? { traceId } : {}),
  };
}
