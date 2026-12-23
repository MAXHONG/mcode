import type { MessageLabels } from "./messageLabels.js";
import type { MessageMention } from "./messageRecord.js";
import type { Fields } from "./payload.js";

/** 卡片里的容器可以套很多层；再深就不看了，免得被特意做出来的卡片拖垮。 */
const MAX_DEPTH = 8;

export interface RichTextContext {
  labels: MessageLabels;
  mentions: readonly MessageMention[];
  nameOf(id: string): string | null;
  /** 转换时发现 @ 了所有人就记下来。 */
  mentionsAll: boolean;
}

/** 富文本和卡片都是“若干行，每行若干个元素”。 */
export function renderRows(rows: unknown, context: RichTextContext): string {
  if (!Array.isArray(rows)) return "";
  const lines = rows.map((row) =>
    (Array.isArray(row) ? row : [row]).map((item) => element(item, context, 0)).join(""),
  );
  return lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** 不认识的元素只取它的文字和里面的元素。 */
function element(value: unknown, context: RichTextContext, depth: number): string {
  if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return "";
  if (Array.isArray(value)) return value.map((item) => element(item, context, depth + 1)).join("");
  const {
    tag,
    text,
    href,
    user_id: person,
    user_name: name,
    elements,
    placeholder,
  } = value as Fields;
  const { labels } = context;
  const content = typeof text === "string" ? text : "";
  switch (tag) {
    case "a":
      return typeof href === "string" && href && href !== content
        ? `[${content || href}](${href})`
        : content;
    case "at":
      return mention(String(person), typeof name === "string" ? name : null, context);
    case "img":
      return labels.image;
    case "media":
      return labels.video(null);
    case "emotion":
      return labels.sticker;
    case "hr":
      return labels.divider;
    case "code_block":
      return `\n${content}\n`;
    case "md":
      return markdown(content, context);
    case "button":
      return content && `[${content}]`;
    default: {
      const own = content || (typeof placeholder === "string" ? `[${placeholder}]` : "");
      return replaceMentions(own, context) + element(elements ?? null, context, depth + 1);
    }
  }
}

/** 图片和 @ 换成文字，其余保留原样。 */
function markdown(text: string, context: RichTextContext): string {
  const plain = text
    .replace(/!\[[^\]\n]{0,200}\]\([^)\n]{0,2000}\)/gu, context.labels.image)
    .replace(
      /<at user_id="([^"\n]{1,100})">([^<\n]{0,100})<\/at>/gu,
      (_, id: string, name: string) => mention(id, name || null, context),
    );
  return replaceMentions(plain, context);
}

/** @_user_1 是 @_user_10 的开头，所以整个占位符一起匹配，不逐个替换。 */
export function replaceMentions(text: string, context: RichTextContext): string {
  return text.replace(/@_user_\d{1,6}|@_all(?!\w)/gu, (key) => {
    const known = key === "@_all" || context.mentions.some((item) => item.key === key);
    return known ? mention(key, null, context) : key;
  });
}

/** id 可能是占位符，也可能就是这个人的编号。 */
function mention(id: string, givenName: string | null, context: RichTextContext): string {
  const { labels, mentions, nameOf } = context;
  if (id === "@_all" || id === "all") {
    context.mentionsAll = true;
    return `@${labels.everyone}`;
  }
  const found = mentions.find((item) => item.key === id || item.id === id);
  return `@${found?.name ?? givenName ?? nameOf(found?.id ?? id) ?? labels.someone}`;
}
