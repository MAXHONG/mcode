/**
 * 搜索和核对摘录共用的归一化：全半角、大小写和空白不影响匹配。
 * 中文没有词边界，按子串匹配；库里保存归一化后的副本，查询用同一函数处理。
 */
export function normalizeForSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

/** 去掉空词和重复词，保持原顺序。 */
export function normalizeTerms(terms: readonly string[]): string[] {
  return [...new Set(terms.map(normalizeForSearch).filter((term) => term.length > 0))];
}

/** 把用户输入的一行搜索词拆开；引号内的内容保持完整。 */
export function splitSearchQuery(query: string): string[] {
  const parts = query.match(/"[^"]+"|“[^”]+”|[^\s,，、;；]+/gu) ?? [];
  return normalizeTerms(parts.map((part) => part.replace(/^["“]|["”]$/gu, "")));
}
