/**
 * 插件写的文字是外部文字。双向控制符、零宽字符这类看不见的格式字符会改变显示顺序、冒充别的名字，
 * 全部去掉；U+200C、U+200D 是拼写波斯文和组合表情要用的，保留。换行和制表符换成空格。
 */
const INVISIBLE_FORMATTING = /(?![\u200C\u200D])\p{Cf}/gu;
const BREAKS = /[\s\p{Cc}]+/gu;

export const FOREIGN_TEXT_LIMIT = {
  label: 60,
  version: 32,
  description: 300,
  /** 域名最长 253，再加端口。截断网址会藏住真正的域名，超过这个长度的已经不是网址。 */
  address: 260,
} as const;

export function foreignText(value: string, maxLength: number): string {
  const text = value.replace(INVISIBLE_FORMATTING, "").replace(BREAKS, " ").trim();
  const characters = [...text];
  return characters.length > maxLength ? `${characters.slice(0, maxLength).join("")}…` : text;
}
