import { singleLine } from "./textTools.js";

/** 合并区域，下标从 0 开始，两端都包含；row 是 rows 的下标。 */
export interface CellMerge {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface TableShape {
  /** 表头之前的标题行、说明行（下标）。 */
  leading: number[];
  /** 表头首行（下标）。 */
  header: number;
  /** 只有一行单个单元格时没有表格，为空数组，内容在 leading 里。 */
  columns: string[];
  /** 与 columns 一一对应的表头原文：没有写的为空，重名的不加序号。 */
  labels: string[];
  /** 数据行：index 是原来的行下标，cells 与 columns 等长。 */
  rows: Array<{ index: number; cells: string[] }>;
  firstColumn: number;
  lastColumn: number;
}

const MAX_HEADER_SEARCH = 30;
const MAX_HEADER_ROWS = 4;
const NUMERIC = /^[-+]?[\d.,]+%?$/u;
const YEAR = /^(?:19|20)\d{2}$/u;
const DATE = /^\d{4}(?:[-/.]\d{1,2}[-/.]\d{1,2}|\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)/u;
const LABELLED = /^[^\d\s：:（(]{1,8}[：:]/u;
const UNIT = /^(?:金额|货币)?单位[：:]/u;

function filledColumns(row: readonly string[]): number[] {
  return row.flatMap((cell, column) => (cell.trim() ? [column] : []));
}

/** “部门：运营部”“制表人：张三”这类说明行有多个单元格，但不是表头。 */
function isInfoRow(row: readonly string[], filled: readonly number[]): boolean {
  return filled.every((column) => /[^\d\s][:：]/u.test(row[column]!));
}

/** 表头里可以有年份，不会有别的数字和日期。 */
function isHeaderCell(cell: string): boolean {
  return YEAR.test(cell) || (!NUMERIC.test(cell) && !DATE.test(cell));
}

/**
 * “编制单位：星河科技 | | 2026年11月30日 | 单位：元”：报表表头上面的说明行。
 * 不是每格都带冒号，所以还要看下面是不是一行更完整的表头。
 * “单位：万元 | 2025年 | 2026年”是表头：左上角写单位，其余各格是列名或一串日期。
 */
function isAboveHeader(
  cells: readonly string[],
  below: readonly string[] | undefined,
  isGrouped: boolean,
): boolean {
  if (!below || below.length < cells.length || !below.every(isHeaderCell)) return false;
  if (cells.slice(1).some((cell) => UNIT.test(cell))) return true;
  if (!cells.some((cell) => LABELLED.test(cell))) return false;
  const dates = cells.filter((cell) => DATE.test(cell)).length;
  return dates === 1 || (below.length > cells.length && dates === 0 && !isGrouped);
}

/** 多级表头的第一行：左上角向下合并，或者除左上角外至少有两个分组名称。说明行也会横向合并。 */
function isGroupRow(
  rows: readonly string[][],
  filled: readonly number[][],
  merges: readonly CellMerge[],
  index: number,
): boolean {
  if (findHeaderEnd(rows, filled, merges, index) === index) return false;
  const names = filled[index]!.slice(1).filter((column) => {
    const cell = rows[index]![column]!.trim();
    return !LABELLED.test(cell) && !DATE.test(cell);
  });
  return names.length > 1 || merges.some((merge) => merge.top === index && merge.bottom > index);
}

function findHeader(
  rows: readonly string[][],
  filled: readonly number[][],
  merges: readonly CellMerge[],
): number {
  const present = filled.flatMap((columns, index) => (columns.length > 0 ? [index] : []));
  const last = present.at(-1);
  const candidates = present.slice(0, MAX_HEADER_SEARCH).filter((index) => {
    const columns = filled[index]!;
    return index !== last && columns.length > 1 && !isInfoRow(rows[index]!, columns);
  });
  const cellsOf = (index: number | undefined) =>
    index === undefined ? undefined : filled[index]!.map((column) => rows[index]![column]!.trim());
  const header = candidates.find(
    (index, position) =>
      !isAboveHeader(
        cellsOf(index)!,
        cellsOf(candidates[position + 1]),
        isGroupRow(rows, filled, merges, index),
      ),
  );
  if (header !== undefined) return header;
  return present.find((index) => filled[index]!.length > 1) ?? present[0] ?? -1;
}

/**
 * 多级表头：上一行有横向合并，下一行只在这些合并区域下面有文字时，下一行也是表头。
 * 返回表头的最后一行。
 */
function findHeaderEnd(
  rows: readonly string[][],
  filled: readonly number[][],
  merges: readonly CellMerge[],
  header: number,
): number {
  let end = header;
  while (end + 1 < rows.length && end - header + 1 < MAX_HEADER_ROWS) {
    const next = end + 1;
    const groups = merges.filter((merge) => merge.top === end && merge.right > merge.left);
    const columns = filled[next]!;
    // 左上角写着单位、没有和下面的“部门”合并时，那一列也算。
    const covered = columns.every(
      (column) =>
        UNIT.test(rows[end]![column]?.trim() ?? "") ||
        groups.some((group) => column >= group.left && column <= group.right),
    );
    // 数据行也按同样方式合并时，它不是下一级表头。
    const sameLayout = groups.some((group) =>
      merges.some(
        (merge) => merge.top === next && merge.left === group.left && merge.right === group.right,
      ),
    );
    if (groups.length === 0 || columns.length === 0 || !covered || sameLayout) break;
    // “部门”这样的列名向下合并到了这一行，它就一定还是表头，哪怕写的是“1、2、3”。
    const spanned = merges.some((merge) => merge.top <= end && merge.bottom >= next);
    if (!spanned && !columns.every((column) => isHeaderCell(rows[next]![column]!.trim()))) break;
    end = next;
  }
  return end;
}

/** 数字只补首列：合并的金额属于整组，补到每一行会让合计翻倍；日期、部门等文字补全后才能逐行筛选。 */
function fillMerges(
  rows: readonly string[][],
  merges: readonly CellMerge[],
  headerEnd: number,
  firstColumn: number,
): string[][] {
  const filled = rows.map((row) => [...row]);
  for (const merge of merges) {
    const value = rows[merge.top]?.[merge.left] ?? "";
    if (!value.trim()) continue;
    const inHeader = merge.top <= headerEnd;
    if (!inHeader && merge.left !== firstColumn && NUMERIC.test(value.trim())) continue;
    const bottom = Math.min(merge.bottom, rows.length - 1);
    for (let row = merge.top; row <= bottom; row += 1) {
      const right = inHeader ? merge.right : merge.left;
      for (let column = merge.left; column <= right; column += 1) filled[row]![column] ||= value;
    }
  }
  return filled;
}

export function uniqueNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, index) => {
    const base = raw || `列${index + 1}`;
    let name = base;
    for (let copy = 2; used.has(name); copy += 1) name = `${base}(${copy})`;
    used.add(name);
    return name;
  });
}

/** 从原始单元格里分出标题行、表头和数据行。整行为空的行忽略；全表为空时返回 null。 */
export function shapeTable(
  rows: readonly string[][],
  merges: readonly CellMerge[] = [],
): TableShape | null {
  const filled = rows.map(filledColumns);
  const header = findHeader(rows, filled, merges);
  if (header < 0) return null;
  if (filled[header]!.length === 1 && filled.filter((columns) => columns.length > 0).length === 1) {
    return {
      leading: [header],
      header,
      columns: [],
      labels: [],
      rows: [],
      firstColumn: 0,
      lastColumn: 0,
    };
  }
  const leading = filled.flatMap((columns, index) =>
    index < header && columns.length > 0 ? [index] : [],
  );
  const headerEnd = findHeaderEnd(rows, filled, merges, header);
  const bodyColumns = filled.slice(header).flat();
  const firstColumn = bodyColumns.reduce((min, column) => Math.min(min, column), Infinity);
  const lastColumn = bodyColumns.reduce((max, column) => Math.max(max, column), 0);
  const values = fillMerges(rows, merges, headerEnd, firstColumn);
  const labels: string[] = [];
  for (let column = firstColumn; column <= lastColumn; column += 1) {
    const levels = values
      .slice(header, headerEnd + 1)
      .map((row) => singleLine(row[column] ?? ""))
      .filter(Boolean);
    labels.push([...new Set(levels)].join("/"));
  }
  return {
    leading,
    header,
    columns: uniqueNames(labels),
    labels,
    rows: filled.flatMap((present, index) => {
      if (index <= headerEnd || present.length === 0) return [];
      const cells = labels.map((_, offset) => values[index]![firstColumn + offset] ?? "");
      return [{ index, cells }];
    }),
    firstColumn,
    lastColumn,
  };
}
