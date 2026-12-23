import type { ParsedDocument, ParseSheet } from "./contract.js";
import { DocumentBuilder } from "./documentBuilder.js";
import { appendSheet, type SheetContent, toMerges } from "./sheetWriter.js";
import { MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "./tableLimits.js";
import { uniqueNames } from "./tableShape.js";
import { cleanText, singleLine } from "./textTools.js";

/** 按与 Excel 相同的上限取出单元格，返回非空单元格数，用来控制整份文档的总量。 */
function readCells(
  sheet: ParseSheet,
  name: string,
  cellBudget: number,
): { content: SheetContent; cellCount: number } {
  const columns = sheet.columns?.length ? sheet.columns.slice(0, MAX_TABLE_COLUMNS) : undefined;
  const width = columns?.length ?? MAX_TABLE_COLUMNS;
  // 没给列名时，表头也占一行。
  const maxRows = columns ? MAX_TABLE_ROWS : MAX_TABLE_ROWS + 1;
  const kept: number[] = [];
  const cells: string[][] = [];
  let cellCount = 0;
  let truncated = sheet.truncated || (sheet.columns?.length ?? 0) > width;
  for (const [index, source] of sheet.rows.entries()) {
    const row = source.map(cleanText);
    const filled = row.flatMap((cell, column) => (cell.trim() ? [column] : []));
    // 列名已知的表里，空行也是平台上的一条记录，留着数量才和平台一致。
    if (filled.length === 0 && !columns) continue;
    if (cells.length >= maxRows || cellCount >= cellBudget) {
      truncated = true;
      break;
    }
    if ((filled.at(-1) ?? 0) >= width) truncated = true;
    cells.push(row.slice(0, width));
    kept.push(index);
    cellCount += filled.filter((column) => column < width).length;
  }
  const rowNumber = (index: number) => sheet.rowNumbers?.[index] ?? index + 1;
  const ranges = (sheet.merges ?? []).map(({ top, bottom, left, right }) => ({
    from: { column: left + 1, row: top },
    to: { column: right + 1, row: bottom },
  }));
  return {
    content: {
      name,
      hidden: sheet.hidden ?? false,
      ...(columns ? { columns } : {}),
      cells,
      rowNumbers: kept.map(rowNumber),
      hiddenRows: new Set(sheet.hiddenRows?.map(rowNumber)),
      merges: toMerges(ranges, kept),
      truncated,
    },
    cellCount,
  };
}

/** 在线表格：单元格已经是文字，与 Excel 用同一套表头识别、定位符和上限。 */
export function parseSheets(sheets: readonly ParseSheet[]): ParsedDocument {
  const builder = new DocumentBuilder();
  // 按表名查表和定位，重名的要分开。
  const names = uniqueNames(
    sheets.map(({ name }, index) => singleLine(name) || `表格 ${index + 1}`),
  );
  let budget = MAX_TABLE_CELLS;
  let truncated = false;
  let rowCount = 0;
  for (const [index, sheet] of sheets.entries()) {
    const { content, cellCount } = readCells(sheet, names[index]!, budget);
    budget -= cellCount;
    truncated ||= content.truncated;
    rowCount += appendSheet(builder, content);
  }
  if (truncated) builder.warn({ code: "content-truncated", detail: String(rowCount) });
  return builder.finish("xlsx", null);
}
