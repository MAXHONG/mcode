import type { z } from "zod";

type ModelJsonResult<T> =
  | { ok: true; value: T }
  /** reason 会写进重试提示，只描述格式，不含模型输出的内容。 */
  | { ok: false; reason: string };

/** 从多少个 { 开始尝试；防止满屏括号的输出反复扫描。 */
const MAX_STARTS = 20;

/**
 * 从模型输出里取出第一个符合 schema 的 JSON 对象。
 * 能容忍思考段、代码围栏、前后说明、尾逗号、字符串里没有转义的换行和反斜杠；不猜测缺失的结尾。
 */
export function readModelJson<T>(raw: string, schema: z.ZodType<T>): ModelJsonResult<T> {
  const text = raw.split(/<\/think>/iu).at(-1) ?? "";
  let reason = "没有找到完整的 JSON 对象";
  let start = text.indexOf("{");
  for (let tries = 0; start >= 0 && tries < MAX_STARTS; tries += 1) {
    const found = readObject(text, start);
    if (found) {
      const checked = schema.safeParse(found.value);
      if (checked.success) return { ok: true, value: checked.data };
      const path = checked.error.issues[0]?.path.join(".");
      reason = path ? `字段 ${path} 缺失或格式不对` : "JSON 的结构不对";
    }
    start = text.indexOf("{", found?.end ?? start + 1);
  }
  return { ok: false, reason };
}

/**
 * 从 start 处的括号取到配对的结尾，边扫描边修正常见的小错。
 * 没有配对的结尾或仍不是合法 JSON 时返回 null。
 */
function readObject(text: string, start: number): { value: unknown; end: number } | null {
  let json = "";
  let depth = 0;
  let inString = false;
  let trailingComma = -1;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (char === "\\") {
        const next = text[index + 1] ?? "";
        json += /["\\/bfnrtu]/u.test(next) ? char + next : `\\\\${next}`;
        index += 1;
      } else {
        inString = char !== '"';
        json += char < " " ? JSON.stringify(char).slice(1, -1) : char;
      }
      continue;
    }
    if (char === "}" || char === "]") {
      if (trailingComma >= 0) json = json.slice(0, trailingComma);
      depth -= 1;
    } else if (char === "{" || char === "[") {
      depth += 1;
    }
    if (char === '"') inString = true;
    if (char === ",") trailingComma = json.length;
    else if (char.trim()) trailingComma = -1;
    json += char;
    if (depth > 0) continue;
    try {
      return { value: JSON.parse(json) as unknown, end: index + 1 };
    } catch {
      return null;
    }
  }
  return null;
}
