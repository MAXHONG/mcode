import { requireId, requireList, requireObject } from "./shape.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

/** 平台一页最多 30 条；检索词多了要排队，只用前几个。 */
const MAX_PAGE = 30;
const MAX_TERMS = 4;

/** 用平台的搜索排序：命中的检索词越多越靠前，一样多时按各次结果里最好的名次。 */
export async function searchDocuments(
  call: CallTool,
  terms: readonly string[],
  limit: number,
  options: CallOptions,
): Promise<string[]> {
  const found = new Map<string, { hits: number; rank: number }>();
  const pageSize = Math.min(Math.max(limit, 1), MAX_PAGE);
  for (const keyword of terms.slice(0, MAX_TERMS)) {
    const page = await call("doc", "search_documents", { keyword, pageSize }, options);
    for (const [rank, value] of requireList(page, "documents").entries()) {
      const id = requireId(requireObject(value), "nodeId");
      const earlier = found.get(id) ?? { hits: 0, rank };
      found.set(id, { hits: earlier.hits + 1, rank: Math.min(earlier.rank, rank) });
    }
  }
  return [...found]
    .sort(([, left], [, right]) => right.hits - left.hits || left.rank - right.rank)
    .slice(0, limit)
    .map(([id]) => id);
}
