import type { ParsedDocument, ParsedTable, ParsedTableRow } from "#src/library-parse/contract.js";
import { findBlockIndex } from "#src/library-parse/index.js";

/** 一个表格段落对应的表和行；大表会拆成多个段落，各占一段连续的行。 */
interface BlockRows {
  table: ParsedTable;
  rows: ParsedTableRow[];
}

const MAX_CELL_CHARS = 420;

/**
 * 按段落下标索引表格行；没有结构化行的表格段落不在结果里。传入 only 时只找这一段。
 * 查一次定位符要扫一遍全文，而同一张表的行和段落顺序一致，所以两端落在同一段时中间不必再查。
 */
export function tableRowsByBlock(document: ParsedDocument, only?: number): Map<number, BlockRows> {
  const byBlock = new Map<number, BlockRows>();
  const indexes = document.blocks.flatMap((block, index) =>
    block.kind === "table" ? [index] : [],
  );
  const tablesOnly = { ...document, blocks: indexes.map((index) => document.blocks[index]!) };
  for (const table of document.tables) {
    const locate = (row: number) =>
      indexes[findBlockIndex(tablesOnly, table.rows[row]!.anchor)] ?? -1;
    const assign = (from: number, to: number): void => {
      if (from > to) return;
      const first = locate(from);
      const last = from === to ? first : locate(to);
      // 正文超过上限时，后面的行可能没有对应的段落。
      if (only !== undefined && (only < first || (last >= 0 && only > last))) return;
      if (first !== last) {
        const middle = Math.floor((from + to) / 2);
        assign(from, middle);
        assign(middle + 1, to);
      } else if (first >= 0) {
        const rows = table.rows.slice(from, to + 1);
        const entry = byBlock.get(first);
        if (entry) entry.rows.push(...rows);
        else byBlock.set(first, { table, rows });
      }
    };
    assign(0, table.rows.length - 1);
  }
  return byBlock;
}

export function renderRow(cells: readonly string[]): string {
  const texts = cells.map((cell) =>
    cell
      .replace(/\s*\n\s*/gu, " ")
      .replace(/\|/gu, "\\|")
      .trim(),
  );
  return `| ${texts.join(" | ")} |`;
}

function clipCell(cell: string): string {
  return cell.length <= MAX_CELL_CHARS ? cell : `${cell.slice(0, MAX_CELL_CHARS)}…`;
}

/** 去掉 Markdown 表格的分隔行，它不是原文内容。 */
export function withoutTableRules(text: string): string {
  return text.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*(?:\n|$)/gmu, "");
}

export interface TablePart {
  /** 从表格中间开始时为第一行的定位符。 */
  anchor: string | null;
  text: string;
  /** 后面还有行时，下一行的定位符。 */
  nextAnchor: string | null;
}

/**
 * 从 firstRow 起取放得下的行，带上表头。
 * 一行都放不下时返回 null；required 为 true 时至少给一行。
 */
export function cropTable(
  { table, rows }: BlockRows,
  firstRow: number,
  maxChars: number,
  required: boolean,
): TablePart | null {
  const lines = [renderRow(table.columns)];
  let remaining = maxChars - lines[0]!.length;
  let next = firstRow;
  for (; next < rows.length; next += 1) {
    const forced = required && next === firstRow;
    const cells = rows[next]!.cells;
    const line = renderRow(forced ? cells.map(clipCell) : cells);
    remaining -= line.length + 1;
    if (remaining < 0 && !forced) break;
    lines.push(line);
  }
  if (next === firstRow) return null;
  const nextAnchor = rows[next]?.anchor ?? null;
  return {
    anchor: firstRow > 0 ? rows[firstRow]!.anchor : null,
    text: lines.join("\n"),
    // 压缩过的 HTML 整张表共用一个定位符，翻页会原地打转，只能跳过剩下的行。
    nextAnchor: nextAnchor === rows[firstRow]!.anchor ? null : nextAnchor,
  };
}

/** 给界面看的大表格片段，写明前后各省略了多少行。 */
export function markdownTablePart(source: BlockRows, firstRow: number, maxChars: number): string {
  const [header = "", ...rows] =
    cropTable(source, firstRow, maxChars, true)?.text.split("\n") ?? [];
  const after = source.rows.length - firstRow - rows.length;
  return [
    header,
    `|${" --- |".repeat(Math.max(1, source.table.columns.length))}`,
    ...(firstRow > 0 ? [`| …（前面还有 ${firstRow} 行） |`] : []),
    ...rows,
    ...(after > 0 ? [`| …（后面还有 ${after} 行） |`] : []),
  ].join("\n");
}
