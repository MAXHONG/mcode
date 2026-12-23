import { LibraryError } from "@mcode/shared";
import type { ParsedDocument } from "../contract.js";
import { columnName, formatSheetName } from "../anchors.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { MAX_TABLE_CELLS } from "../tableLimits.js";
import { shapeTable } from "../tableShape.js";
import { readCellDisplays } from "./xlsxFormats.js";
import { readSharedStrings, readSheet, type SheetData, type WorkbookContext } from "./xlsxSheet.js";
import { readCoreTitle, readRelationships, visitXml } from "./xml.js";
import type { ZipPackage } from "./zipPackage.js";

interface SheetReference {
  name: string;
  part: string;
  hidden: boolean;
}

async function readWorkbook(zip: ZipPackage, mainPart: string) {
  const relationships = await readRelationships(zip, mainPart);
  const partOf = (type: string) =>
    [...relationships.values()].find((item) => item.type.endsWith(`/${type}`))?.target ?? "";
  const sheets: SheetReference[] = [];
  let date1904 = false;
  const found = await visitXml(zip, mainPart, {
    open(name, attributes) {
      if (name === "workbookPr") date1904 = /^(?:1|true)$/u.test(attributes.date1904 ?? "");
      if (name !== "sheet" || !attributes.name) return;
      const id = Object.entries(attributes).find(([key]) => key.endsWith(":id"))?.[1];
      const relationship = id ? relationships.get(id) : undefined;
      // 图表工作表没有单元格。
      if (relationship?.type.endsWith("/worksheet")) {
        const hidden = /hidden/iu.test(attributes.state ?? "");
        sheets.push({ name: attributes.name, part: relationship.target, hidden });
      }
    },
  });
  if (!found || sheets.length === 0) throw new LibraryError("file-corrupt");
  const context: WorkbookContext = {
    strings: await readSharedStrings(zip, partOf("sharedStrings")),
    displays: await readCellDisplays(zip, partOf("styles")),
    date1904,
  };
  return { sheets, context };
}

/** 单元格批注常写着口径和例外，没有读取，要计数提示。 */
async function countComments(zip: ZipPackage, sheetPart: string): Promise<number> {
  let count = 0;
  for (const { target, type } of (await readRelationships(zip, sheetPart)).values()) {
    if (!type.endsWith("/comments")) continue;
    await visitXml(zip, target, {
      open(name) {
        if (name === "comment") count += 1;
      },
    });
  }
  return count;
}

/** 写出一个工作表，返回保留的数据行数。 */
function appendSheet(
  builder: DocumentBuilder,
  reference: SheetReference,
  sheet: SheetData,
): number {
  const shape = shapeTable(sheet.cells, sheet.merges);
  if (!shape && !sheet.truncated) return 0;
  const sheetName = formatSheetName(reference.name);
  // 隐藏的表多半是旧版或过程数据，用户打开文件看不到，要标出来。
  const name = reference.hidden ? `${reference.name}（隐藏的表）` : reference.name;
  builder.heading(`${sheetName}!A1`, 1, name);
  if (!shape) return 0;
  const range = (first: number, last: number, from: number, to: number) =>
    `${sheetName}!${columnName(from + 1)}${sheet.rowNumbers[first]}` +
    `:${columnName(to + 1)}${sheet.rowNumbers[last]}`;
  for (const row of shape.leading) {
    const cells = sheet.cells[row]!;
    const from = cells.findIndex((cell) => cell.trim());
    const text = cells.filter((cell) => cell.trim()).join("  ");
    builder.text(range(row, row, from, cells.length - 1), text);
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
      ...(sheet.hiddenRows.has(sheet.rowNumbers[row.index]!) ? { hidden: true } : {}),
    })),
    truncated: sheet.truncated,
    blockAnchor: (first, last) =>
      first < 0
        ? rowRange(shape.header, shape.header)
        : rowRange(rows[first]!.index, rows[last]!.index),
  });
  return rows.length;
}

export async function parseXlsx(zip: ZipPackage, mainPart: string): Promise<ParsedDocument> {
  const { sheets, context } = await readWorkbook(zip, mainPart);
  const builder = new DocumentBuilder();
  let budget = MAX_TABLE_CELLS;
  let truncated = false;
  let rowCount = 0;
  for (const reference of sheets) {
    const sheet = await readSheet(zip, reference.part, context, budget);
    budget -= sheet.cellCount;
    truncated ||= sheet.truncated;
    rowCount += appendSheet(builder, reference, sheet);
    builder.addUnread(await countComments(zip, reference.part));
  }
  if (truncated) builder.warn({ code: "content-truncated", detail: String(rowCount) });
  const images = [...zip.names].filter((name) => name.startsWith("xl/media/")).length;
  builder.checkImages(images);
  return builder.finish("xlsx", await readCoreTitle(zip));
}
