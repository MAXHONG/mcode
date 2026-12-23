/** 全半角、大小写和空白不影响匹配。中文没有词边界，按子串找；库里存归一化后的副本。 */
export function normalizeForSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

/** 每个词都要扫一遍全文；再多的词对结果没有帮助。 */
const MAX_TERMS = 8;

/** 用空白隔开的几个词都要出现。 */
export function searchTerms(query: string | undefined): string[] {
  const terms = (query ?? "").split(/\s+/u).map(normalizeForSearch);
  return [...new Set(terms.filter((term) => term.length > 0))].slice(0, MAX_TERMS);
}

/** 截短时不能把一个表情或生僻字切成两半。 */
export function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars);
}
