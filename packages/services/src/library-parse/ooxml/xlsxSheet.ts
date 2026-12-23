import { parseCellRef } from "../anchors.js";
import type { CellMerge } from "../tableShape.js";
import { MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "../tableLimits.js";
import { cleanText } from "../textTools.js";
import { formatNumericCell, type NumberDisplay } from "./xlsxFormats.js";
import { visitXml, type XmlAttributes } from "./xml.js";
import type { ZipPackage } from "./zipPackage.js";

export interface WorkbookContext {
  strings: readonly string[];
  displays: ReadonlyArray<NumberDisplay | null>;
  date1904: boolean;
}

export interface SheetData {
  /** 工作表里的真实行号，与 cells 一一对应。 */
  rowNumbers: number[];
  /** 隐藏的行号；筛选后保存的文件里，被筛掉的行也是隐藏的。 */
  hiddenRows: Set<number>;
  cells: string[][];
  merges: CellMerge[];
  /** 非空单元格数，用来控制整份文档的上限。 */
  cellCount: number;
  truncated: boolean;
}

/** `_x000D_` 是 Excel 对控制字符的转义。 */
export function decodeSheetText(text: string): string {
  return cleanText(
    text.replace(/_x([0-9A-Fa-f]{4})_/gu, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    ),
  );
}

export async function readSharedStrings(zip: ZipPackage, part: string): Promise<string[]> {
  const strings: string[] = [];
  let current = "";
  let inText = false;
  let phonetic = false;
  await visitXml(zip, part, {
    open(name) {
      if (name === "si") current = "";
      // 注音文字不是单元格内容。
      else if (name === "rPh") phonetic = true;
      else if (name === "t") inText = !phonetic;
    },
    close(name) {
      if (name === "si") strings.push(decodeSheetText(current));
      else if (name === "rPh") phonetic = false;
      else if (name === "t") inText = false;
    },
    text(text) {
      if (inText) current += text;
    },
  });
  return strings;
}

interface PendingCell {
  attributes: XmlAttributes;
  value: string;
  inline: string;
  formula: string;
  /** 共享公式只在第一个单元格写出内容，其余的只有编号。 */
  sharedFormula: boolean;
}

function isoCell(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z?)?$/u.exec(value);
  return match ? (match[2] ? `${match[1]} ${match[2]}` : match[1]!) : value;
}

function cellText(cell: PendingCell, workbook: WorkbookContext): string {
  const { t: type, s: style } = cell.attributes;
  // 有的导出程序给空单元格也标上 t="s"，Number("") 会变成第 0 条字符串。
  if (type === "s") return cell.value.trim() ? (workbook.strings[Number(cell.value)] ?? "") : "";
  if (type === "inlineStr") return decodeSheetText(cell.inline);
  if (type === "str") return decodeSheetText(cell.value);
  if (type === "b") return cell.value === "1" ? "TRUE" : cell.value ? "FALSE" : "";
  if (type === "e") return cell.value;
  if (type === "d") return isoCell(cell.value);
  if (cell.value) {
    return formatNumericCell(cell.value, workbook.displays[Number(style)], workbook.date1904);
  }
  // 公式没有缓存结果时写出公式本身：不自己计算，也不能让单元格看起来是空的。
  if (cell.formula) return `=${cell.formula}`;
  return cell.sharedFormula ? "=（公式没有计算结果）" : "";
}

interface MergeRange {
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

function toMerges(ranges: readonly MergeRange[], rowNumbers: readonly number[]): CellMerge[] {
  return ranges.flatMap(({ from, to }) => {
    const top = lowerBound(rowNumbers, from.row);
    // 左上角所在行不存在时，合并区域里没有值可补。
    if (rowNumbers[top] !== from.row || from.column > MAX_TABLE_COLUMNS) return [];
    const bottom = lowerBound(rowNumbers, to.row + 1) - 1;
    const right = Math.min(to.column, MAX_TABLE_COLUMNS) - 1;
    return [{ top, bottom, left: from.column - 1, right }];
  });
}

/** 合并区域写在所有行后面。超出上限后继续扫过这么多行去找它，否则多级表头会认错。 */
const MAX_SKIPPED_ROWS = 100_000;

/** 流式读取一个工作表；达到行数或单元格上限后不再保留内容。 */
export async function readSheet(
  zip: ZipPackage,
  part: string,
  workbook: WorkbookContext,
  cellBudget: number,
): Promise<SheetData> {
  const sheet: SheetData = {
    rowNumbers: [],
    hiddenRows: new Set(),
    cells: [],
    merges: [],
    cellCount: 0,
    truncated: false,
  };
  const ranges: MergeRange[] = [];
  let rowNumber = 0;
  let column = 0;
  let row: string[] = [];
  let cell: PendingCell | null = null;
  let target: "value" | "inline" | "formula" | null = null;
  let phonetic = false;
  let skippedRows = 0;

  const storeCell = (pending: PendingCell) => {
    const text = cellText(pending, workbook);
    if (!text.trim()) return;
    if (column > MAX_TABLE_COLUMNS) {
      sheet.truncated = true;
      return;
    }
    while (row.length < column) row.push("");
    row[column - 1] = text;
    sheet.cellCount += 1;
  };

  await visitXml(zip, part, {
    open(name, attributes) {
      if (name === "row") {
        rowNumber = Number(attributes.r) || rowNumber + 1;
        column = 0;
        row = [];
        if (sheet.cells.length > MAX_TABLE_ROWS || sheet.cellCount >= cellBudget) {
          sheet.truncated = true;
          skippedRows += 1;
          if (skippedRows > MAX_SKIPPED_ROWS) return "stop";
        } else if (/^(?:1|true)$/u.test(attributes.hidden ?? "")) sheet.hiddenRows.add(rowNumber);
      } else if (name === "c" && skippedRows === 0) {
        column = parseCellRef(attributes.r ?? "")?.column ?? column + 1;
        cell = { attributes, value: "", inline: "", formula: "", sharedFormula: false };
      } else if (name === "rPh") phonetic = true;
      else if (name === "v") target = "value";
      else if (name === "f") {
        target = "formula";
        if (cell) cell.sharedFormula = attributes.t === "shared";
      } else if (name === "t") target = phonetic ? null : "inline";
      else if (name === "mergeCell") {
        const [from, to] = (attributes.ref ?? "").split(":").map(parseCellRef);
        if (from && to) ranges.push({ from, to });
      }
      return undefined;
    },
    close(name) {
      if (name === "c" && cell) {
        storeCell(cell);
        cell = null;
      } else if (name === "row" && row.length > 0) {
        sheet.rowNumbers.push(rowNumber);
        sheet.cells.push(row);
      } else if (name === "rPh") phonetic = false;
      if (name === "v" || name === "f" || name === "t") target = null;
    },
    text(text) {
      if (cell && target) cell[target] += text;
    },
  });
  sheet.merges = toMerges(ranges, sheet.rowNumbers);
  return sheet;
}
