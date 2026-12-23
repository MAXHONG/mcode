import { LibraryError } from "@mcode/shared";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ParsedDocument } from "../contract.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { usefulTitle } from "../documentTitle.js";
import { visibleLength } from "../textTools.js";
import { openPdf, type OpenedPdf } from "./pdfDocument.js";
import { insertAnnotations } from "./pdfForm.js";
import { dropPageFurniture } from "./pdfFurniture.js";
import { type PdfPage, planHeadings } from "./pdfHeadings.js";
import { buildLines, buildParagraphs, type TextLine, type TextSpan } from "./pdfLines.js";

const MAX_PAGES = 3_000;
/** 平均每页可见字符少于此数时视为扫描件。 */
const MIN_CHARS_PER_PAGE = 20;
/** 只剩页码的页视为没有文字。 */
const MIN_PAGE_CHARS = 4;
/** 缺字超过此比例要告知内容不全；个别缺字在正文里已有占位符。 */
const MAX_UNMAPPED_RATIO = 0.01;
/** 字体没有对应的 Unicode 时，取出来的是占位符或控制字符。 */
const UNMAPPED = /\uFFFD|[^\P{Cc}\s]/gu;

interface PageLines {
  number: number;
  /** 没有取出来的字符数。 */
  unmapped: number;
  /** 没有读取的批注数。 */
  comments: number;
  height: number;
  width: number;
  lines: TextLine[];
}

/** 先画完普通单元格，再画标题和折行的单元格；按位置排好，文字才能回到自己的行。 */
function inReadingOrder(spans: readonly TextSpan[]): TextSpan[] {
  return spans
    .filter((span) => span.text.trim())
    .map((span) => ({ ...span, endsLine: false }))
    .sort((a, b) => a.y - b.y);
}

async function readPage(pdf: OpenedPdf, number: number, isSheet: boolean): Promise<PageLines> {
  const page = await pdf.document.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const spans: TextSpan[] = [];
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0] = pdf.transform(
      viewport.transform as number[],
      item.transform as number[],
    );
    const angle = Math.abs((Math.atan2(b, a) * 180) / Math.PI) % 90;
    // 斜着的文字是水印，每页重复且会打断正文。
    if (angle > 5 && angle < 85) continue;
    spans.push({
      text: item.str,
      x,
      y,
      width: item.width,
      size: Math.hypot(c, d) || item.height,
      endsLine: item.hasEOL,
    });
  }
  const comments = await insertAnnotations(pdf, page, viewport.transform as number[], spans);
  page.cleanup();
  const lines = buildLines(isSheet ? inReadingOrder(spans) : spans);
  const text = lines.map((line) => line.text).join("");
  const unmapped = text.match(UNMAPPED)?.length ?? 0;
  return {
    number,
    unmapped,
    comments,
    height: viewport.height,
    width: viewport.width,
    lines: unmapped > visibleLength(text) * 0.3 ? [] : lines,
  };
}

async function readInfo(document: PDFDocumentProxy): Promise<{ title: string; creator: string }> {
  const metadata = await document.getMetadata().catch(() => null);
  const info = metadata?.info as { Title?: unknown; Creator?: unknown } | undefined;
  const textOf = (value: unknown) => (typeof value === "string" ? value : "");
  return { title: textOf(info?.Title), creator: textOf(info?.Creator) };
}

export async function parsePdf(bytes: Uint8Array, cmapUrl: URL): Promise<ParsedDocument> {
  const pdf = await openPdf(bytes, cmapUrl);
  const { document } = pdf;
  try {
    const pageCount = Math.min(document.numPages, MAX_PAGES);
    const rawPages: PageLines[] = [];
    const info = await readInfo(document);
    // LibreOffice 表格导出的 PDF。其他软件基本按阅读顺序输出，多栏页面更不能按高低重排。
    const isSheet = info.creator === "Calc";
    for (let number = 1; number <= pageCount; number += 1) {
      rawPages.push(await readPage(pdf, number, isSheet));
    }
    dropPageFurniture(rawPages);
    const charsOf = (page: PageLines) =>
      page.lines.reduce((total, line) => total + visibleLength(line.text), 0);
    const chars = rawPages.map(charsOf);
    const total = chars.reduce((sum, count) => sum + count, 0);
    if (total < pageCount * MIN_CHARS_PER_PAGE) {
      throw new LibraryError("needs-ocr", String(pageCount));
    }

    const pages: PdfPage[] = rawPages.map(({ number, lines, width }) => ({
      number,
      paragraphs: buildParagraphs(lines, width),
    }));
    const headings = await planHeadings(document, pages);
    const builder = new DocumentBuilder({ numberFirst: true });
    for (const { number, paragraphs } of pages) {
      const anchor = `page:${number}`;
      const plans = headings.get(number) ?? [];
      for (let index = 0; index <= paragraphs.length; index += 1) {
        const here = plans.filter((plan) => plan.at === index);
        for (const { heading } of here) builder.heading(anchor, heading.level, heading.text);
        const paragraph = paragraphs[index];
        if (paragraph && here.every((plan) => plan.inserted)) builder.text(anchor, paragraph.text);
      }
    }

    const emptyPages = chars.filter((count) => count < MIN_PAGE_CHARS).length;
    builder.addUnread(rawPages.reduce((sum, page) => sum + page.comments, emptyPages));
    if (document.numPages > MAX_PAGES) {
      builder.warn({ code: "content-truncated", detail: String(document.numPages) });
    }
    const unmapped = rawPages.reduce((sum, page) => sum + page.unmapped, 0);
    if (pdf.missingCMaps.size > 0 || unmapped > total * MAX_UNMAPPED_RATIO) {
      builder.warn({ code: "file-corrupt", detail: String(unmapped) });
    }
    return builder.finish("pdf", usefulTitle(info.title));
  } finally {
    await document.destroy();
  }
}
