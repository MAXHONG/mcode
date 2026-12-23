import { LibraryError } from "@mcode/shared";
import type { ParsedDocument } from "../contract.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { inferHeadingLevels } from "../headingRules.js";
import { shapeTable, type TableShape } from "../tableShape.js";
import { singleLine } from "../textTools.js";
import { DocxNumbering } from "./docxNumbering.js";
import { DocxStyles } from "./docxStyles.js";
import {
  contentOf,
  DOCX_FILTER,
  type DocxParagraph,
  type DocxTable,
  DocxTextReader,
} from "./docxText.js";
import { child, readCoreTitle, readRelationships, readXmlTree, type XmlNode } from "./xml.js";
import type { ZipPackage } from "./zipPackage.js";

type DocxItem =
  | ({ kind: "paragraph"; index: number } & DocxParagraph)
  | ({ kind: "table"; index: number } & DocxTable);

/** 脚注标记写在单元格里会让“市场部”变成另一个值，筛选和统计就漏掉它。 */
function withoutMarkers(table: DocxTable): string[][] {
  const cells = table.cells.map((row) => [...row]);
  for (const { row, column, text } of table.notes) {
    const marker = text.slice(0, text.indexOf("]") + 1);
    cells[row]![column] = cells[row]![column]!.replace(marker, "").trim();
  }
  return cells;
}

/** 单元格的脚注写在表格后面，注明是哪一行、哪一列的。 */
function appendCellNotes(
  builder: DocumentBuilder,
  table: DocxTable,
  shape: TableShape,
  anchor: string,
): void {
  for (const { row, column, text } of table.notes) {
    const record = shape.rows.find((item) => item.index === row)?.cells[0];
    const name = row < shape.header ? "" : shape.columns[column - shape.firstColumn];
    const place = [record, name].filter(Boolean).map((part) => singleLine(part!));
    builder.text(anchor, [place.join(" / "), text].filter(Boolean).join(" "));
  }
}

function appendTable(builder: DocumentBuilder, table: DocxTable, index: number): void {
  const anchor = `t:${index}`;
  const cells = withoutMarkers(table);
  const shape = shapeTable(cells, table.merges);
  if (!shape) return;
  // 一列的表格是文本框或提示框，不是数据表。
  if (shape.firstColumn === shape.lastColumn) {
    const notes = table.notes.map((note) => note.text);
    builder.text(anchor, [...table.cells.flat(), ...notes].filter(Boolean).join("\n"));
    return;
  }
  const rowAnchor = (row: number) => `${anchor}/r${row + 1}`;
  for (const row of shape.leading) {
    builder.text(rowAnchor(row), cells[row]!.filter(Boolean).join("  "));
  }
  builder.table({
    columns: shape.columns,
    rows: shape.rows.map((row) => ({ anchor: rowAnchor(row.index), cells: row.cells })),
    blockAnchor: (first) => (first <= 0 ? anchor : rowAnchor(shape.rows[first]!.index)),
  });
  appendCellNotes(builder, table, shape, anchor);
}

function appendParagraph(
  builder: DocumentBuilder,
  item: DocxParagraph & { index: number },
  inferredLevel: number | null,
): void {
  const anchor = `p:${item.index}`;
  const level = item.style.isTitle ? 1 : (item.style.heading ?? inferredLevel);
  if (level) builder.heading(anchor, level, item.text);
  else builder.text(anchor, item.text, item.label || item.style.isList ? "list" : "text");
  for (const note of item.notes) builder.text(anchor, note);
}

function hasContent(node: XmlNode): boolean {
  return node.children.some(
    (item) => (item.name === "w:t" && item.text.trim()) || hasContent(item),
  );
}

export async function parseDocx(zip: ZipPackage, mainPart: string): Promise<ParsedDocument> {
  const root = await readXmlTree(zip, mainPart, DOCX_FILTER);
  const body = root && child(root, "w:body");
  if (!body) throw new LibraryError("file-corrupt");
  const relationships = [...(await readRelationships(zip, mainPart)).values()];
  const partOf = (type: string) =>
    relationships.find((relationship) => relationship.type.endsWith(`/${type}`))?.target ?? "";
  const styles = new DocxStyles(await readXmlTree(zip, partOf("styles"), DOCX_FILTER));
  const numbering = new DocxNumbering(
    await readXmlTree(zip, partOf("numbering"), DOCX_FILTER),
    styles,
  );
  const notes = new Map<string, XmlNode>();
  for (const kind of ["footnote", "endnote"]) {
    const part = await readXmlTree(zip, partOf(`${kind}s`), DOCX_FILTER);
    for (const note of part?.children ?? []) notes.set(`${kind}:${note.attributes["w:id"]}`, note);
  }
  const reader = new DocxTextReader(styles, numbering, notes);

  const items: DocxItem[] = [];
  let paragraphs = 0;
  let tables = 0;
  for (const node of contentOf(body)) {
    if (node.name === "w:p") {
      paragraphs += 1;
      items.push({ kind: "paragraph", index: paragraphs, ...reader.paragraph(node) });
    } else if (node.name === "w:tbl") {
      tables += 1;
      items.push({ kind: "table", index: tables, ...reader.table(node) });
    } else if (node.name === "w:altChunk") reader.unread += 1;
  }

  const styled = items.some((item) => item.kind === "paragraph" && item.style.heading && item.text);
  const inferred = styled
    ? []
    : inferHeadingLevels(items.map((item) => (item.kind === "paragraph" ? item.text : "")));
  const builder = new DocumentBuilder();
  let title: string | null = null;
  items.forEach((item, position) => {
    if (item.kind === "table") appendTable(builder, item, item.index);
    else if (!item.style.isTableOfContents) {
      if (item.style.isTitle) title ??= singleLine(item.text) || null;
      appendParagraph(builder, item, inferred[position] ?? null);
    }
  });
  // 只有图片的文档多半是扫描件，不能当成空文件。
  if (builder.isEmpty && [...zip.names].some((name) => name.startsWith("word/media/"))) {
    throw new LibraryError("needs-ocr");
  }
  builder.checkImages(reader.images);
  const comments = await readXmlTree(zip, partOf("comments"), DOCX_FILTER);
  builder.addUnread(reader.unread + (comments?.children.filter(hasContent).length ?? 0));
  return builder.finish("docx", title ?? (await readCoreTitle(zip)));
}
