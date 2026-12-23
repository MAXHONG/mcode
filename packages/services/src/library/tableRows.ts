import type { ParsedTable, ParsedTableRow } from "#src/library-parse/contract.js";
import { normalizeForSearch } from "./searchText.js";

const SUMMARY_NAME = /^(?:合计|总计|小计|累计|总数|共计|(?:grand|sub)?total):?$/u;
/** “累计”“总数”出现在后面的列时，多半是口径或指标，不是汇总行。 */
const GROUP_SUMMARY_NAME = /^(?:合计|总计|小计|(?:grand|sub)?total):?$/u;
const SUMMARY_SUFFIX = /(?:合计|总计|小计):?$/u;
const MAX_SUMMARY_CHARS = 12;
/** 分组合并后，“小计”前面可能还有一两列分组名。 */
const LEADING_CELLS = 3;
const SERIAL_COLUMN = /^(?:序号|编号|no\.?|#)$/u;
const SERIAL_NUMBER = /^[(（]?\d+[)）.、]?$/u;

interface TableRows {
  /** 一行一条记录。只有序号的行是预留的空行，不在其中。 */
  records: ParsedTableRow[];
  /** “合计”“运营部小计”这类汇总行，不是记录，计数时不能算进去。 */
  summaries: ParsedTableRow[];
}

const rowsByTable = new WeakMap<ParsedTable, TableRows>();

export function tableRows(table: ParsedTable): TableRows {
  let rows = rowsByTable.get(table);
  if (!rows) {
    rows = { records: [], summaries: [] };
    const serial = table.columns.findIndex((name) => SERIAL_COLUMN.test(normalizeForSearch(name)));
    for (const row of table.rows) {
      if (isSummary(row)) rows.summaries.push(row);
      else if (!isPlaceholder(row, serial)) rows.records.push(row);
    }
    rowsByTable.set(table, rows);
  }
  return rows;
}

function isPlaceholder(row: ParsedTableRow, serial: number): boolean {
  return (
    serial >= 0 &&
    row.cells.length > 1 &&
    SERIAL_NUMBER.test(row.cells[serial]!.trim()) &&
    row.cells.every((cell, column) => column === serial || !cell.trim())
  );
}

function isSummary(row: ParsedTableRow): boolean {
  const leading: string[] = [];
  for (const cell of row.cells) {
    if (cell.trim()) leading.push(normalizeForSearch(cell));
    if (leading.length === LEADING_CELLS) break;
  }
  const [first = ""] = leading;
  return (
    SUMMARY_NAME.test(first) ||
    leading.slice(1).some((cell) => GROUP_SUMMARY_NAME.test(cell)) ||
    (first.length <= MAX_SUMMARY_CHARS && SUMMARY_SUFFIX.test(first))
  );
}
