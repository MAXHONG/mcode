import type { ParsedTable, ParsedTableRow } from "#src/library-parse/contract.js";
import { normalizeForSearch } from "./searchText.js";

const SUMMARY_NAME = /^(?:合计|总计|小计|累计|总数|共计|(?:grand|sub)?total):?$/u;
const SUMMARY_SUFFIX = /(?:合计|总计|小计):?$/u;
const MAX_SUMMARY_CHARS = 12;
/** 分组合并后，“小计”前面可能还有一两列分组名。 */
const LEADING_CELLS = 3;

interface TableRows {
  /** 一行一条记录。 */
  records: ParsedTableRow[];
  /** “合计”“运营部小计”这类汇总行，不是记录，计数时不能算进去。 */
  summaries: ParsedTableRow[];
}

const rowsByTable = new WeakMap<ParsedTable, TableRows>();

export function tableRows(table: ParsedTable): TableRows {
  let rows = rowsByTable.get(table);
  if (!rows) {
    rows = { records: [], summaries: [] };
    for (const row of table.rows) (isSummary(row) ? rows.summaries : rows.records).push(row);
    rowsByTable.set(table, rows);
  }
  return rows;
}

function isSummary(row: ParsedTableRow): boolean {
  const leading: string[] = [];
  for (const cell of row.cells) {
    if (cell.trim()) leading.push(normalizeForSearch(cell));
    if (leading.length === LEADING_CELLS) break;
  }
  const [first = ""] = leading;
  return (
    leading.some((cell) => SUMMARY_NAME.test(cell)) ||
    (first.length <= MAX_SUMMARY_CHARS && SUMMARY_SUFFIX.test(first))
  );
}
