import { t } from "./language.js";
import { CheckFailure, requireNoIssues } from "./report.js";
import { findIssues, type Shape } from "./shape.js";

const MAX_PAGES = 5_000;

export interface Listing<P> {
  pages: P[];
  count: number;
}

/** 从头翻到尾，每页都核对。没有明说列完，或者 cursor 原地打转，都算失败。 */
export async function readAllPages<
  P extends { items: unknown[]; nextCursor?: string; complete?: true },
>(method: string, shape: Shape, read: (cursor: string | null) => Promise<P>): Promise<Listing<P>> {
  const pages: P[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let count = 0;
  while (pages.length < MAX_PAGES) {
    const page: P = await read(cursor);
    requireNoIssues(findIssues(shape, page, method));
    pages.push(page);
    count += page.items.length;
    if (page.complete && page.nextCursor !== undefined)
      throw new CheckFailure([
        `${method}: ${t("nextCursor 和 complete 只能给一个", "give either nextCursor or complete, not both")}`,
      ]);
    if (page.complete) return { pages, count };
    if (page.nextCursor === undefined)
      throw new CheckFailure([
        `${method}: ${t(
          "既没有 nextCursor 也没有 complete。列完了要写 complete: true，没列完要返回错误",
          "neither nextCursor nor complete. Send complete: true at the end, or an error if it was cut short",
        )}`,
      ]);
    if (cursors.has(page.nextCursor))
      throw new CheckFailure([
        `${method}.nextCursor: ${t("和之前的一样，会一直循环", "repeats an earlier one and would loop")}`,
      ]);
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new CheckFailure([
    `${method}: ${t(`超过 ${MAX_PAGES} 页`, `more than ${MAX_PAGES} pages`)}`,
  ]);
}
