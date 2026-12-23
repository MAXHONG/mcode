import { LibraryError } from "@mcode/shared";
import type { ParsedDocument } from "../contract.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { appendSheet } from "../sheetWriter.js";
import { MAX_TABLE_CELLS } from "../tableLimits.js";
import { readCellDisplays } from "./xlsxFormats.js";
import { readSharedStrings, readSheet, type WorkbookContext } from "./xlsxSheet.js";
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
    rowCount += appendSheet(builder, { ...reference, ...sheet });
    builder.addUnread(await countComments(zip, reference.part));
  }
  if (truncated) builder.warn({ code: "content-truncated", detail: String(rowCount) });
  const images = [...zip.names].filter((name) => name.startsWith("xl/media/")).length;
  builder.checkImages(images);
  return builder.finish("xlsx", await readCoreTitle(zip));
}
