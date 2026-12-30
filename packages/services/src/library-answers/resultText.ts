import type { LibraryDate } from "@mcode/shared";

/** 编号、方括号和空格占用的字数。 */
const LABEL_ROOM = 10;

/** 和没有权限不是一回事：用户自己点一下就能补上，说成没有权限会让人去找文档负责人。 */
export const ASK_TO_AUTHORIZE =
  "与问题有关时，回答里要说明是还没有授权，不要说成没有权限，也不能当作没有；可以在设置的“连接”里补授权，公司的管理员没有开通的要先请他开通。";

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

/** 列出名称；放不下时写明一共有多少个，不能让人以为列全了。 */
export function listText(items: readonly string[], separator: string, max: number): string {
  let text = "";
  for (const [index, item] of items.entries()) {
    const next = index === 0 ? item : `${separator}${item}`;
    if (index > 0 && text.length + next.length > max)
      return `${text}…（共 ${items.length} 个，只列出前 ${index} 个）`;
    text += next;
  }
  return text;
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
