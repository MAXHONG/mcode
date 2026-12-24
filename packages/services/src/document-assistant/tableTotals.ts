import type { LibraryTableResult } from "#src/library/catalog.js";
import { clipText, listText, oneLine } from "./resultText.js";

/** 程序在符合条件的全部行上算出来的合计和分组。 */
export type TableTotals = Pick<LibraryTableResult, "sums" | "groups">;

/** 要合计哪几列、按哪一列分组，都写列名。 */
export interface TotalsWanted {
  sum: readonly string[];
  groupBy: string | null;
}

const MAX_NAME_CHARS = 60;
const MAX_GROUPS_CHARS = 4_000;

/** 每一行都由程序看过、算过，不只是把行列出来。 */
export const isComputed = (
  conditions: readonly unknown[],
  { sum, groupBy }: TotalsWanted,
): boolean => conditions.length > 0 || sum.length > 0 || groupBy !== null;

/** 列名和分组的值来自文档，只在资料标记里面用。没有要合计、分组时为空文字。 */
export function totalsText({ sums, groups }: TableTotals): string {
  const name = (text: string) => clipText(oneLine(text), MAX_NAME_CHARS) || "（空）";
  const lines = sums.map(({ column, total, added, blank, unrecognized, fromStored }) => {
    const stored = fromStored ? "，显示时四舍五入过，这是按表里存的数加的" : "";
    const left = [
      ...(blank > 0 ? [`${blank} 行没有填`] : []),
      ...(unrecognized > 0 ? [`${unrecognized} 行不是能相加的数`] : []),
    ];
    const note = left.length > 0 ? `；另有 ${left.join("、")}，没有算进去，要告诉用户` : "";
    return `“${name(column)}”合计 ${total}（加了 ${added} 行${stored}${note}）`;
  });
  const grouped = groups.map(({ value, count, totals }) =>
    [
      `${name(value)}：${count} 行`,
      ...totals.map((total, index) => `“${name(sums[index]!.column)}”合计 ${total}`),
    ].join("，"),
  );
  return [
    ...lines,
    ...(grouped.length > 0
      ? [`分成 ${groups.length} 组：\n${listText(grouped, "\n", MAX_GROUPS_CHARS)}`]
      : []),
  ].join("\n");
}
