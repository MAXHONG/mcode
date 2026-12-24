import { quoteData } from "#src/private-model/index.js";

/** 给模型看的文字：一行、截断、列名单。 */

/** 标题、表名、列名都是别人起的，可能写成一句程序的话：截短，也不放在资料标记外面。 */
const MAX_NAME_CHARS = 60;

export const quoteName = (name: string): string =>
  quoteData(clipText(oneLine(name), MAX_NAME_CHARS));

export const quoteNames = (names: readonly string[]): string =>
  quoteData(
    listText(
      names.map((name) => `“${clipText(oneLine(name), MAX_NAME_CHARS)}”`),
      "、",
      2_000,
    ),
  );

export function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** 按长度截断，不切断一个表情。 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)}…`;
}

/** 放不下时写明一共有多少个，不能让人以为列全了。 */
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

/** 从 from 开始取放得下的几行，至少一行；返回下一行的下标，取完了为 null。isCut 是第一行自己就放不下，截短了。 */
export function takeLines(
  lines: readonly string[],
  from: number,
  max: number,
): { text: string; next: number | null; isCut: boolean } {
  const taken: string[] = [];
  let used = 0;
  let index = from;
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (taken.length > 0 && used + line.length > max) break;
    taken.push(clipText(line, max));
    used += line.length + 1;
  }
  return {
    text: taken.join("\n"),
    next: index < lines.length ? index : null,
    isCut: (lines[from]?.length ?? 0) > max,
  };
}
