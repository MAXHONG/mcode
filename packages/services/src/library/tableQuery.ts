import {
  LibraryError,
  libraryDateOverlaps,
  parseLibraryDate,
  type LibraryDate,
} from "@mcode/shared";
import type { ParsedDocument, ParsedTable, ParsedTableRow } from "#src/library-parse/contract.js";
import type { LibraryTableFilter, LibraryTableQuery, LibraryTableResult } from "./catalog.js";
import { normalizeForSearch } from "./searchText.js";
import { tableRows } from "./tableRows.js";

/** 单元格没有填写时为 blank，内容识别不了时为 unrecognized；两者都不能判断是否符合。 */
type CellVerdict = boolean | "blank" | "unrecognized";
type CellTest = (cell: string) => CellVerdict;

const MAX_SUMMARY_ROWS = 5;

/**
 * 按条件统计一张表，数量只由这里得出。条件之间是“并且”。
 * 表、列或条件值不明确时抛 invalid-request（detail 为 table、column 或 value），不猜。
 */
export function runTableQuery(
  document: ParsedDocument,
  query: Omit<LibraryTableQuery, "documentId">,
): Omit<LibraryTableResult, "document" | "incomplete"> {
  const wantedColumns = [
    ...query.filters.map((filter) => filter.column),
    ...(query.groupBy ? [query.groupBy] : []),
  ];
  const table = pickTable(document.tables, query.table, wantedColumns);
  const { records, summaries } = tableRows(table);
  const tests = query.filters.map((filter) => {
    const column = requireColumn(table, filter.column);
    return { column, matches: cellTest(filter, columnCells(records, column)) };
  });
  const groupColumn = query.groupBy ? requireColumn(table, query.groupBy) : null;

  const matched: ParsedTableRow[] = [];
  let unrecognized = 0;
  let blank = 0;
  for (const row of records) {
    const verdicts = tests.map(({ column, matches }) => matches(row.cells[column] ?? ""));
    if (verdicts.includes(false)) continue;
    if (verdicts.includes("unrecognized")) unrecognized += 1;
    else if (verdicts.includes("blank")) blank += 1;
    else matched.push(row);
  }
  return {
    table: table.name,
    columns: table.columns,
    tables: document.tables
      .filter((other) => other !== table)
      .map((other) => ({
        name: other.name,
        columns: other.columns,
        rowCount: tableRows(other).records.length,
      })),
    filterColumns: tests.map(({ column }) => table.columns[column]!),
    groupColumn: groupColumn === null ? null : table.columns[groupColumn]!,
    matched: matched.length,
    unrecognized,
    blank,
    rowCount: records.length,
    rows: matched.slice(0, Math.max(0, query.limit)),
    hidden: matched.filter((row) => row.hidden).length,
    summaryCount: summaries.length,
    summaryRows: summaries.slice(0, MAX_SUMMARY_ROWS),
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

/**
 * 完全相同的优先，其次是名字里包含所写的文字；有多个候选时视为不明确。
 * 反过来“关闭日期”不能当成“日期”：用错列得到的数量看上去和正确的一样。
 */
function matchName(names: readonly string[], wanted: string): number | null {
  const normalized = names.map(normalizeForSearch);
  const only = (matches: (name: string) => boolean): number | null => {
    const found = normalized.flatMap((name, index) => (matches(name) ? [index] : []));
    return found.length === 1 ? found[0]! : null;
  };
  if (normalized.includes(wanted)) return only((name) => name === wanted);
  return only((name) => containsName(name, wanted));
}

/** “11月”里的“1月”不算包含。 */
function containsName(name: string, wanted: string): boolean {
  for (let at = name.indexOf(wanted); at >= 0; at = name.indexOf(wanted, at + 1)) {
    const cutsBefore = /^\d/u.test(wanted) && /\d$/u.test(name.slice(0, at));
    const cutsAfter = /\d$/u.test(wanted) && /^\d/u.test(name.slice(at + wanted.length));
    if (!cutsBefore && !cutsAfter) return true;
  }
  return false;
}

function columnCells(rows: readonly ParsedTableRow[], column: number): string[] {
  return rows.map((row) => normalizeForSearch(row.cells[column] ?? ""));
}

function cellTest(filter: LibraryTableFilter, column: readonly string[]): CellTest {
  const value = normalizeForSearch(filter.value ?? "");
  switch (filter.op) {
    case "equals":
      return equalTo(filter.value ?? "", column);
    case "not-equals": {
      const equals = equalTo(filter.value ?? "", column);
      return (cell) => !equals(cell);
    }
    case "one-of": {
      const tests = (filter.values ?? []).map((wanted) => equalTo(wanted, column));
      if (tests.length === 0) throw new LibraryError("invalid-request", "value");
      return (cell) => tests.some((equals) => equals(cell));
    }
    case "contains":
      if (!value) throw new LibraryError("invalid-request", "value");
      return (cell) => normalizeForSearch(cell).includes(value);
    case "not-contains":
      if (!value) throw new LibraryError("invalid-request", "value");
      return (cell) => !normalizeForSearch(cell).includes(value);
    case "empty":
      return (cell) => normalizeForSearch(cell) === "";
    case "not-empty":
      return (cell) => normalizeForSearch(cell) !== "";
    case "at-least":
    case "at-most": {
      const bound = parseAmount(value);
      if (bound === null) throw new LibraryError("invalid-request", "value");
      const direction = filter.op === "at-least" ? 1 : -1;
      return (cell) => {
        const text = normalizeForSearch(cell);
        if (text === "") return "blank";
        const amount = parseAmount(text);
        return amount === null ? "unrecognized" : amountDifference(amount, bound) * direction >= 0;
      };
    }
    case "date-range": {
      const from = parseBound(filter.value)?.from;
      const to = parseBound(filter.to)?.to;
      if ((!from && !to) || (from && to && from > to)) {
        throw new LibraryError("invalid-request", "value");
      }
      return (cell) => {
        if (cell.trim() === "") return "blank";
        const date = parseCellDate(cell);
        return date === null ? "unrecognized" : libraryDateOverlaps(date, { from, to });
      };
    }
    default:
      // 条件来自模型的工具参数，不能假设一定是约定的几种。
      throw new LibraryError("invalid-request", "op");
  }
}

/** 同一天、同一个数有不同写法（“2026/11/5”“1,000.00”），文字不同时再按数值和日期比较。 */
function equalTo(value: string, column: readonly string[]): (cell: string) => boolean {
  const wanted = normalizeForSearch(value);
  const amount = isCode(wanted) || isNumbered(column) ? null : parseAmount(wanted);
  // 写了几点几分就是要那一个时刻，不能换成一整天。
  const date = /\d[:：]\d{2}/u.test(value) ? null : parseCellDate(value);
  return (cell) => {
    const text = normalizeForSearch(cell);
    if (text === wanted) return true;
    const cellAmount = amount && !isCode(text) ? parseAmount(text) : null;
    if (amount && cellAmount) return amountDifference(cellAmount, amount) === 0;
    const cellDate = date && text ? parseCellDate(cell) : null;
    return Boolean(date && cellDate && cellDate.from >= date.from && cellDate.to <= date.to);
  };
}

/** “007”是编号，不等于 7；超过 15 位的是单号、卡号，换成数值会丢掉末几位。 */
function isCode(normalized: string): boolean {
  return /^0\d/u.test(normalized) || /^[-+]?\d{16,}$/u.test(normalized);
}

/**
 * 条款“1.1”和“1.10”、月份“2026.1”和“2026.10”是两个编号，不是同一个数。
 * 小数位数有长有短、又留着末尾的零，才是编号：金额要么位数统一，要么不写末尾的零。
 */
function isNumbered(column: readonly string[]): boolean {
  const decimals = column.flatMap((cell) => /^\d+\.(\d+)$/u.exec(cell)?.[1] ?? []);
  return (
    new Set(decimals.map((digits) => digits.length)).size > 1 &&
    decimals.some((digits) => /[1-9]0+$/u.test(digits))
  );
}

function parseBound(value: string | undefined): LibraryDate | null {
  if (!value?.trim()) return null;
  const date = parseCellDate(value);
  if (!date) throw new LibraryError("invalid-request", "value");
  return date;
}

interface Amount {
  value: number;
  percent: boolean;
}

/** 识别“1,234.50元”“￥3.5万”“85%”。带其他文字的不当作数字。 */
function parseAmount(normalized: string): Amount | null {
  const plain = normalized
    .replace(/[¥$]/gu, "")
    .replace("\u2212", "-")
    .replace(/(\d),(?=\d{3}(?:\D|$))/gu, "$1");
  const match = /^([-+]?\d*\.?\d+)([万亿]?)([元%]?)$/u.exec(plain);
  if (!match) return null;
  const unit = match[2] === "万" ? 1e4 : match[2] === "亿" ? 1e8 : 1;
  return { value: exact(Number(match[1]) * unit), percent: match[3] === "%" };
}

function amountDifference(left: Amount, right: Amount): number {
  if (left.percent === right.percent) return left.value - right.value;
  return percentOf(left) - percentOf(right);
}

/** 只有一边带百分号时换成同一单位：0.9 和 90 都当作 90%。 */
function percentOf({ value, percent }: Amount): number {
  return percent || Math.abs(value) > 1 ? value : exact(value * 100);
}

/** 去掉二进制小数的误差，1.13 万要等于 11300。 */
function exact(value: number): number {
  return Number(value.toPrecision(15));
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
