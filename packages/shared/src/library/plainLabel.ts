/**
 * 别人起的名字（文档标题、文件夹、账号）放进界面之前用它清理：换行会撑开一行；双向控制符能让
 * 文件名倒着显示成另一个名字；零宽字符让两个不同的名字看上去一样。
 * 表情和部分文字要靠 U+200C、U+200D 连接，因此不能去掉所有格式字符。
 */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

export function plainLabel(text: string, maxChars: number): string {
  const clean = text.replace(BREAKS, " ").replace(INVISIBLE, "").trim();
  if (clean.length <= maxChars) return clean;
  // 不把一个表情切成两半。
  return clean.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, "");
}
