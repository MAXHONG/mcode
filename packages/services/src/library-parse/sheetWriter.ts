import { columnName, formatSheetName } from "./anchors.js";
import type { DocumentBuilder } from "./documentBuilder.js";
import { MAX_TABLE_COLUMNS } from "./tableLimits.js";
import { type CellMerge, shapeTable, type TableShape, uniqueNames } from "./tableShape.js";
import { singleLine } from "./textTools.js";

/** 一张工作表的单元格文字；Excel 文件和在线表格都换成这种形式再写出。 */
export interface SheetContent {
  name: string;
  hidden: boolean;
  /** 列名已知时每一行都是记录，不再从内容里找表头。 */
  columns?: readonly string[];
  cells: string[][];
  /** 真实行号，与 cells 一一对应。 */
  rowNumbers: number[];
  /** 隐藏的真实行号。 */
  hiddenRows: ReadonlySet<number>;
  merges: CellMerge[];
  truncated: boolean;
}

/** 合并区域的原始位置：列从 1 开始，行与 toMerges 的 rowNumbers 同一种编号。 */
export interface MergeRange {
  from: { column: number; row: number };
  to: { column: number; row: number };
}

/** 第一个行号不小于 row 的下标。 */
function lowerBound(rowNumbers: readonly number[], row: number): number {
  let low = 0;
  let high = rowNumbers.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rowNumbers[middle]! < row) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** 空行不保留，合并区域要换算成保留下来的行的下标。 */
export function toMerges(
  ranges: readonly MergeRange[],
  rowNumbers: readonly number[],
): CellMerge[] {
  return ranges.flatMap(({ from, to }) => {
    const top = lowerBound(rowNumbers, from.row);
    // 左上角所在行不存在时，合并区域里没有值可补。
    if (rowNumbers[top] !== from.row || from.column > MAX_TABLE_COLUMNS) return [];
    const bottom = lowerBound(rowNumbers, to.row + 1) - 1;
    const right = Math.min(to.column, MAX_TABLE_COLUMNS) - 1;
    return [{ top, bottom, left: from.column - 1, right }];
  });
}

/** 列名由来源给出，内容里没有表头行。 */
function knownShape(columns: readonly string[], cells: readonly string[][]): TableShape {
  const labels = columns.map(singleLine);
  return {
    leading: [],
    header: -1,
    columns: uniqueNames(labels),
    labels,
    rows: cells.map((row, index) => ({ index, cells: columns.map((_, at) => row[at] ?? "") })),
    firstColumn: 0,
    lastColumn: columns.length - 1,
  };
}

/** 写出一个工作表，返回保留的数据行数。 */
export function appendSheet(builder: DocumentBuilder, sheet: SheetContent): number {
  const { cells, columns, rowNumbers } = sheet;
  const shape = columns ? knownShape(columns, cells) : shapeTable(cells, sheet.merges);
  if (!shape && !sheet.truncated) return 0;
  const sheetName = formatSheetName(sheet.name);
  // 隐藏的表多半是旧版或过程数据，用户打开文件看不到，要标出来。
  const name = sheet.hidden ? `${sheet.name}（隐藏的表）` : sheet.name;
  builder.heading(`${sheetName}!A1`, 1, name);
  if (!shape) return 0;
  // 表头不在内容里时（header 为 -1）没有行号，用第 1 行。
  const range = (first: number, last: number, from: number, to: number) =>
    `${sheetName}!${columnName(from + 1)}${rowNumbers[first] ?? 1}` +
    `:${columnName(to + 1)}${rowNumbers[last] ?? 1}`;
  for (const row of shape.leading) {
    const line = cells[row]!;
    const from = line.findIndex((cell) => cell.trim());
    const text = line.filter((cell) => cell.trim()).join("  ");
    builder.text(range(row, row, from, line.length - 1), text);
  }
  if (shape.columns.length === 0) return 0;
  const { rows } = shape;
  const rowRange = (first: number, last: number) =>
    range(first, last, shape.firstColumn, shape.lastColumn);
  builder.table({
    name,
    columns: shape.columns,
    rows: rows.map((row) => ({
      anchor: rowRange(row.index, row.index),
      cells: row.cells.map((cell) => cell.trim()),
      ...(sheet.hiddenRows.has(rowNumbers[row.index]!) ? { hidden: true } : {}),
    })),
    truncated: sheet.truncated,
    blockAnchor: (first, last) =>
      first < 0
        ? rowRange(shape.header, shape.header)
        : rowRange(rows[first]!.index, rows[last]!.index),
  });
  return rows.length;
}
