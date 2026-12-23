import { LibraryError, type LibraryFileFormat } from "@mcode/shared";
import type { ParsedDocument } from "./contract.js";
import { decodeText } from "./encoding.js";
import { inspectFile, type PlainFormat, readWholeFile } from "./fileSource.js";
import { parseDocx } from "./ooxml/docxParser.js";
import { readRelationships } from "./ooxml/xml.js";
import { parseXlsx } from "./ooxml/xlsxParser.js";
import { openZipPackage } from "./ooxml/zipPackage.js";
import { parsePdf } from "./pdf/pdfParser.js";
import { parseCsvDocument } from "./plain/csv.js";
import { declaredHtmlCharset, parseHtmlDocument } from "./plain/html.js";
import { parseMarkdownDocument } from "./plain/markdown.js";
import { parseTextDocument } from "./plain/text.js";

const PLAIN_PARSERS: Readonly<Record<PlainFormat, (text: string) => ParsedDocument>> = {
  markdown: parseMarkdownDocument,
  text: parseTextDocument,
  html: parseHtmlDocument,
  csv: parseCsvDocument,
};

async function parseOffice(filePath: string): Promise<ParsedDocument> {
  const zip = await openZipPackage(filePath);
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

async function parsePlain(filePath: string, format: PlainFormat): Promise<ParsedDocument> {
  const bytes = await readWholeFile(filePath);
  const { text, damaged } = decodeText(
    bytes,
    format === "html" ? declaredHtmlCharset(bytes) : undefined,
  );
  const document = PLAIN_PARSERS[format](text);
  // 用户能做的是重新导出，而不是拆分文件，所以不用 content-truncated。
  if (damaged > 0) document.warnings.push({ code: "file-corrupt", detail: String(damaged) });
  return document;
}

/** 解析一个文件。扩展名与内容不符时以内容为准；抛出的都是 LibraryError。 */
export async function parseFile(
  filePath: string,
  format: LibraryFileFormat,
  cmapUrl: URL,
): Promise<ParsedDocument> {
  const kind = await inspectFile(filePath, format);
  try {
    if (kind === "zip") return await parseOffice(filePath);
    if (kind === "pdf") return await parsePdf(await readWholeFile(filePath), cmapUrl);
    return await parsePlain(filePath, kind);
  } catch (error) {
    // 解析库对损坏内容抛什么错误都有可能，嵌套过深时是栈溢出；一律归为文件损坏。
    throw error instanceof LibraryError ? error : new LibraryError("file-corrupt");
  }
}
