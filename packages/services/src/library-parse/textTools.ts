/** 汉字、假名、谚文和全角标点：换行拼接时这些字符旁边不加空格。 */
const CJK =
  "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\u3000-\\u303F\\uFF00-\\uFFEF]";
const ENDS_WITH_CJK = new RegExp(`${CJK}$`, "u");
const STARTS_WITH_CJK = new RegExp(`^${CJK}`, "u");

/** 单个 block 的正文上限；超过后按句子拆开。 */
export const MAX_BLOCK_CHARS = 8_000;

/** 去掉不可见字符并统一换行，保留全角空格和制表符。 */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/\u00A0/gu, " ")
    .replace(/[\u200B\u2060\uFEFF\u00AD]/gu, "")
    .replace(/[^\P{Cc}\t\n]/gu, "")
    .toWellFormed();
}

/** 标题、列名等单行文字：所有空白合并成一个空格。 */
export function singleLine(text: string): string {
  return cleanText(text).replace(/\s+/gu, " ").trim();
}

export function visibleLength(text: string): number {
  return text.replace(/\s+/gu, "").length;
}

/** 把同一段里被折行的两部分接起来：任一侧是中文时不加空格。 */
export function joinWrapped(left: string, right: string): string {
  if (!left || !right) return left + right;
  return ENDS_WITH_CJK.test(left.slice(-2)) || STARTS_WITH_CJK.test(right)
    ? left + right
    : `${left} ${right}`;
}

function cutPoint(text: string, limit: number): number {
  const window = text.slice(0, limit);
  const sentence = /^.*(?:[。！？!?；;\n]["”’」』）)]?|\.\s)/su.exec(window);
  if (sentence && sentence[0].length > limit / 4) return sentence[0].length;
  // 没有句子边界时硬切，但不能切断占两个码元的字符。
  const code = text.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

/** 超长单段按句子拆开；拼起来仍是完整原文。 */
export function splitLongText(text: string, limit = MAX_BLOCK_CHARS): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const end = cutPoint(rest, limit);
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  parts.push(rest);
  return parts.map((part) => part.trim()).filter(Boolean);
}
