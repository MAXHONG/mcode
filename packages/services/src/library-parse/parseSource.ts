import { LibraryError, type LibraryFileFormat } from "@mcode/shared";
import type { LibraryParseSource, ParsedDocument } from "./contract.js";
import { decodeText } from "./encoding.js";
import { type FileSource, inspectFile, type PlainFormat, readWholeFile } from "./fileSource.js";
import { parseDocx } from "./ooxml/docxParser.js";
import { readRelationships } from "./ooxml/xml.js";
import { parseXlsx } from "./ooxml/xlsxParser.js";
import { openZipPackage } from "./ooxml/zipPackage.js";
import { parsePdf } from "./pdf/pdfParser.js";
import { parseCsvDocument } from "./plain/csv.js";
import { declaredHtmlCharset, parseHtmlDocument } from "./plain/html.js";
import { parseMarkdownDocument } from "./plain/markdown.js";
import { parseTextDocument } from "./plain/text.js";
import { parseSheets } from "./sheetSource.js";

const PLAIN_PARSERS: Readonly<Record<PlainFormat, (text: string) => ParsedDocument>> = {
  markdown: parseMarkdownDocument,
  text: parseTextDocument,
  html: parseHtmlDocument,
  csv: parseCsvDocument,
};

async function parseOffice(source: FileSource): Promise<ParsedDocument> {
  const zip = await openZipPackage(source);
  try {
    const relationships = [...(await readRelationships(zip, "")).values()];
    const main = relationships.find((item) => item.type.endsWith("/officeDocument"))?.target ?? "";
    if (/^word\/.+\.xml$/u.test(main)) return await parseDocx(zip, main);
    if (/^xl\/.+\.xml$/u.test(main)) return await parseXlsx(zip, main);
    // pptx、xlsb、压缩包等：是 zip，但不是能读的 Office 文件。
    throw new LibraryError("file-corrupt");
  } finally {
    zip.close();
  }
}

async function parsePlain(source: FileSource, format: PlainFormat): Promise<ParsedDocument> {
  const bytes = await readWholeFile(source);
  const { text, damaged } = decodeText(
    bytes,
    format === "html" ? declaredHtmlCharset(bytes) : undefined,
  );
  const document = PLAIN_PARSERS[format](text);
  // 用户能做的是重新导出，而不是拆分文件，所以不用 content-truncated。
  if (damaged > 0) document.warnings.push({ code: "file-corrupt", detail: String(damaged) });
  return document;
}

async function parseFile(
  source: FileSource,
  format: LibraryFileFormat,
  cmapUrl: URL,
): Promise<ParsedDocument> {
  const kind = await inspectFile(source, format);
  if (kind === "zip") return parseOffice(source);
  if (kind === "pdf") return parsePdf(await readWholeFile(source), cmapUrl);
  return parsePlain(source, kind);
}

/** 来源已经知道读不出的部分，与解析时发现的合成一条提示。 */
function addUnreadParts(document: ParsedDocument, count: number): void {
  const known = document.warnings.find((issue) => issue.code === "parts-unread");
  if (known) known.detail = String(Number(known.detail) + count);
  else document.warnings.push({ code: "parts-unread", detail: String(count) });
}

/** 解析一份输入。扩展名与内容不符时以内容为准；抛出的都是 LibraryError。 */
export async function parseSource(
  source: LibraryParseSource,
  unreadParts: number,
  cmapUrl: URL,
): Promise<ParsedDocument> {
  try {
    const document =
      "sheets" in source
        ? parseSheets(source.sheets)
        : await parseFile(source, source.format, cmapUrl);
    if (unreadParts > 0) addUnreadParts(document, unreadParts);
    return document;
  } catch (error) {
    // 解析库对损坏内容抛什么错误都有可能，嵌套过深时是栈溢出；一律归为文件损坏。
    if (!(error instanceof LibraryError)) throw new LibraryError("file-corrupt");
    // 只有图片的在线文档，读到的文字是空的，不能当成空文件。
    if (error.code === "file-empty" && unreadParts > 0) throw new LibraryError("needs-ocr");
    throw error;
  }
}
