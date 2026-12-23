import type { LibraryDate } from "@mcode/shared";

/** 编号、方括号和空格占用的字数。 */
const LABEL_ROOM = 10;

const pad = (value: number) => String(value).padStart(2, "0");

/** 本机时区的 YYYY-MM-DD。 */
export function localDate(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dateText(date: LibraryDate): string {
  return date.from === date.to ? date.from : `${date.from} 至 ${date.to}`;
}

export function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** 按长度截断，不切断代理对。 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** 截取关键词附近的一段；找不到关键词（例如全半角不同）时从开头截取。 */
export function excerptAround(text: string, terms: readonly string[], max: number): string {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  const found = terms
    .map((term) => lower.indexOf(term.toLowerCase()))
    .filter((position) => position >= 0);
  const start = found.length === 0 ? 0 : Math.max(0, Math.min(...found) - Math.floor(max / 4));
  const low = text.charCodeAt(start);
  return clipText(text.slice(low >= 0xdc00 && low <= 0xdfff ? start + 1 : start), max);
}

/**
 * 工具结果里的条目。放不下的条目不登记编号，避免模型引用没有看到的内容；
 * 正文换行一律缩进，文档里的文字不能冒充另一条带编号的结果。
 */
export class EntryList {
  private readonly entries: string[] = [];
  private used = 0;

  constructor(private readonly maxChars: number) {}

  get count(): number {
    return this.entries.length;
  }

  /** 返回 false 表示放不下，后面的条目也不要再加。 */
  add(body: string, label: () => string): boolean {
    const text = body.trim().replace(/\r?\n/gu, "\n  ");
    const room = this.maxChars - this.used - LABEL_ROOM;
    if (text.length > room && this.entries.length > 0) return false;
    const shown = clipText(text, Math.max(room, 1));
    const entry = `${label()} ${shown}${shown.length < text.length ? "…（本条过长，后面没有列出）" : ""}`;
    this.entries.push(entry);
    this.used += entry.length + 1;
    return true;
  }

  toString(): string {
    return this.entries.join("\n");
  }
}
