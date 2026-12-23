import {
  LibraryError,
  libraryDateOverlaps,
  parseLibraryDate,
  type LibraryDate,
} from "@mcode/shared";
import type { ParsedDocument, ParsedTable, ParsedTableRow } from "#src/library-parse/contract.js";
import type { LibraryTableFilter, LibraryTableQuery, LibraryTableResult } from "./catalog.js";
import { normalizeForSearch } from "./searchText.js";

/** 日期或数字条件遇到识别不了的非空单元格时返回 null。 */
type CellTest = (cell: string) => boolean | null;

/**
 * 按条件统计一张表，数量只由这里得出。条件之间是“并且”。
 * 表、列或条件值不明确时抛 invalid-request（detail 为 table、column 或 value），不猜。
 */
export function runTableQuery(
  document: ParsedDocument,
  query: Omit<LibraryTableQuery, "documentId">,
): Omit<LibraryTableResult, "document"> {
  const wantedColumns = [
    ...query.filters.map((filter) => filter.column),
    ...(query.groupBy ? [query.groupBy] : []),
  ];
  const table = pickTable(document.tables, query.table, wantedColumns);
  const tests = query.filters.map((filter) => ({
    column: requireColumn(table, filter.column),
    matches: cellTest(filter),
  }));
  const groupColumn = query.groupBy ? requireColumn(table, query.groupBy) : null;

  const matched: ParsedTableRow[] = [];
  let unrecognized = 0;
  for (const row of table.rows) {
    const results = tests.map(({ column, matches }) => matches(row.cells[column] ?? ""));
    if (results.includes(false)) continue;
    if (results.includes(null)) unrecognized += 1;
    else matched.push(row);
  }
  return {
    table: table.name,
    columns: table.columns,
    tables: document.tables
      .filter((other) => other !== table)
      .map(({ name, columns, rows }) => ({ name, columns, rowCount: rows.length })),
    matched: matched.length,
    unrecognized,
    rowCount: table.rows.length,
    rows: matched.slice(0, Math.max(0, query.limit)),
    groups: groupColumn === null ? [] : countBy(matched.map((row) => row.cells[groupColumn] ?? "")),
    truncated: table.truncated,
  };
}

/** 单元格里的日期。人工填写的日期常带星期，去掉后再识别；没有年份的不猜。 */
export function parseCellDate(cell: string): LibraryDate | null {
  return parseLibraryDate(
    cell.normalize("NFKC").replace(/\s*\(?(?:星期|周)[一二三四五六日天]\)?\s*/gu, " "),
  );
}

function pickTable(
  tables: readonly ParsedTable[],
  name: string | null | undefined,
  wantedColumns: readonly string[],
): ParsedTable {
  const wanted = normalizeForSearch(name ?? "");
  if (wanted) {
    const index = matchName(
      tables.map((table) => table.name),
      wanted,
    );
    if (index !== null) return tables[index]!;
    throw new LibraryError("invalid-request", "table");
  }
  const [first] = tables;
  // 没有用到任何列时只是看看有什么，给第一个表，其余的表列在结果里。
  if (first && (tables.length === 1 || wantedColumns.length === 0)) return first;
  const scores = tables.map(
    (table) => wantedColumns.filter((column) => findColumn(table, column) !== null).length,
  );
  const best = Math.max(0, ...scores);
  if (best === 0 || scores.filter((score) => score === best).length !== 1) {
    throw new LibraryError("invalid-request", "table");
  }
  return tables[scores.indexOf(best)]!;
}

function requireColumn(table: ParsedTable, name: string): number {
  const index = findColumn(table, name);
  if (index === null) throw new LibraryError("invalid-request", "column");
  return index;
}

function findColumn(table: ParsedTable, name: string): number | null {
  const wanted = normalizeForSearch(name);
  return wanted ? matchName(table.columns, wanted) : null;
}

/** 完全相同的优先，其次是互相包含；有多个候选时视为不明确。 */
function matchName(names: readonly string[], wanted: string): number | null {
  const normalized = names.map(normalizeForSearch);
  const only = (matches: (name: string) => boolean): number | null => {
    const found = normalized.flatMap((name, index) => (matches(name) ? [index] : []));
    return found.length === 1 ? found[0]! : null;
  };
  if (normalized.includes(wanted)) return only((name) => name === wanted);
  return only((name) => name !== "" && (name.includes(wanted) || wanted.includes(name)));
}

function cellTest(filter: LibraryTableFilter): CellTest {
  const value = normalizeForSearch(filter.value ?? "");
  switch (filter.op) {
    case "equals":
      return (cell) => normalizeForSearch(cell) === value;
    case "not-equals":
      return (cell) => normalizeForSearch(cell) !== value;
    case "contains":
      if (!value) throw new LibraryError("invalid-request", "value");
      return (cell) => normalizeForSearch(cell).includes(value);
    case "not-empty":
      return (cell) => normalizeForSearch(cell) !== "";
    case "at-least":
    case "at-most": {
      const bound = parseAmount(value);
      if (bound === null) throw new LibraryError("invalid-request", "value");
      const direction = filter.op === "at-least" ? 1 : -1;
      return (cell) => {
        const text = normalizeForSearch(cell);
        const amount = parseAmount(text);
        if (amount === null) return text === "" ? false : null;
        return (amount - bound) * direction >= 0;
      };
    }
    case "date-range": {
      const from = parseBound(filter.value)?.from;
      const to = parseBound(filter.to)?.to;
      if ((!from && !to) || (from && to && from > to)) {
        throw new LibraryError("invalid-request", "value");
      }
      return (cell) => {
        const date = parseCellDate(cell);
        if (date === null) return cell.trim() === "" ? false : null;
        return libraryDateOverlaps(date, { from, to });
      };
    }
    default:
      // 条件来自模型的工具参数，不能假设一定是约定的几种。
      throw new LibraryError("invalid-request", "op");
  }
}

function parseBound(value: string | undefined): LibraryDate | null {
  if (!value?.trim()) return null;
  const date = parseCellDate(value);
  if (!date) throw new LibraryError("invalid-request", "value");
  return date;
}

/** 识别“1,234.50元”“￥3.5万”“85%”；百分号两边都去掉后比较。带其他文字的不当作数字。 */
function parseAmount(normalized: string): number | null {
  const plain = normalized
    .replace(/[¥$]/gu, "")
    .replace("\u2212", "-")
    .replace(/(\d),(?=\d{3}(?:\D|$))/gu, "$1");
  const match = /^([-+]?\d*\.?\d+)([万亿]?)[元%]?$/u.exec(plain);
  if (!match) return null;
  return Number(match[1]) * (match[2] === "万" ? 1e4 : match[2] === "亿" ? 1e8 : 1);
}

function countBy(values: readonly string[]): Array<{ value: string; count: number }> {
  const groups = new Map<string, { value: string; count: number }>();
  for (const value of values) {
    const key = normalizeForSearch(value);
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { value: value.trim(), count: 1 });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}
