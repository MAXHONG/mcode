import type { WireDocumentItem, WirePage } from "./contract.js";

/** 示例：最后一页必须写 complete，否则 Mcode 会认为没有列完。 */
export function examplePage(
  items: WireDocumentItem[],
  nextCursor: string | null,
): WirePage<WireDocumentItem> {
  return nextCursor ? { items, nextCursor } : { items, complete: true };
}
