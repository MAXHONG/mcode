import type { ConnectorText } from "@mcode/shared";
import { z } from "zod";
import { isPublicHttpsUrl } from "#src/connectors/driverKit.js";

/** 来自连接器的文字和链接。会显示给用户、交给模型，因此去掉看不见的控制字符，并限制长度。 */

const MAX_URL_CHARS = 8_192;
const MAX_ID_CHARS = 1_000;
const MAX_CURSOR_CHARS = 4_096;

/** 换行和制表符以外的控制字符，以及能让文字倒着显示的双向控制符。 */
const HIDDEN = /[^\P{Cc}\n\t]|\p{Bidi_Control}/gu;

export function cleanText(value: string, maxChars: number): string {
  return clip(value.replace(/\r\n?/gu, "\n").replace(HIDDEN, ""), maxChars);
}

export function cleanLine(value: string, maxChars: number): string {
  return clip(value.replace(/\s+/gu, " ").replace(HIDDEN, "").trim(), maxChars);
}

/** 截断时不留下半个字符。 */
function clip(value: string, maxChars: number): string {
  const kept =
    value.length > maxChars ? value.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, "") : value;
  return kept.toWellFormed();
}

/** 链接会给用户点开，只留下公开网站的地址；内网地址、直接写 IP 的一律去掉。 */
export function publicLink(value: string | null): string | null {
  if (value === null || value.length > MAX_URL_CHARS || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const secure = new URL(url);
  secure.protocol = "https:";
  return isPublicHttpsUrl(secure.href) ? url.href : null;
}

export const link = z.string().nullable().transform(publicLink);
/** 原样传回给连接器的标识，不显示，也不清洗：改了就认不出来了。 */
export const identifier = z.string().min(1).max(MAX_ID_CHARS);
export const cursor = z.string().min(1).max(MAX_CURSOR_CHARS);
/** 毫秒时间。上限是 Date 能表示的范围。 */
export const timestamp = z.number().min(0).max(8.64e15).transform(Math.trunc);
export const count = z.number().min(0).max(Number.MAX_SAFE_INTEGER).transform(Math.trunc);

export const line = (maxChars: number) =>
  z.string().transform((value) => cleanLine(value, maxChars));
export const requiredLine = (maxChars: number) => line(maxChars).refine((value) => value !== "");
export const text = (maxChars: number) =>
  z.string().transform((value) => cleanText(value, maxChars));

export function bilingual(schema: z.ZodType<string>): z.ZodType<ConnectorText> {
  return z.object({ "zh-CN": schema, "en-US": schema });
}
