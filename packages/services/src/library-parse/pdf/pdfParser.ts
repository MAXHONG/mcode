import { LibraryError } from "@mcode/shared";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ParsedDocument } from "../contract.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { usefulTitle } from "../documentTitle.js";
import { visibleLength } from "../textTools.js";
import { openPdf, type OpenedPdf } from "./pdfDocument.js";
import { type PdfPage, planHeadings } from "./pdfHeadings.js";
import { buildLines, buildParagraphs, type TextLine, type TextSpan } from "./pdfLines.js";

const MAX_PAGES = 3_000;
/** 平均每页可见字符少于此数时视为扫描件。 */
const MIN_CHARS_PER_PAGE = 20;
/** 只剩页码的页视为没有文字。 */
const MIN_PAGE_CHARS = 4;
/** 页眉页脚所在的上下边缘占页高的比例。 */
const MARGIN_RATIO = 0.09;
const PAGE_NUMBER =
  /^[-—–\s]*(?:第\s*)?(?:page\s*)?\d+\s*(?:页)?(?:\s*(?:\/|of|，?\s*共)\s*\d+\s*(?:页)?)?[-—–\s]*$/iu;
/** 缺字超过此比例要告知内容不全；个别缺字在正文里已有占位符。 */
const MAX_UNMAPPED_RATIO = 0.01;
/** 字体没有对应的 Unicode 时，取出来的是占位符或控制字符。 */
const UNMAPPED = /\uFFFD|[^\P{Cc}\s]/gu;

interface PageLines {
  number: number;
  /** 没有取出来的字符数。 */
  unmapped: number;
  height: number;
  width: number;
  lines: TextLine[];
}

async function readPage(pdf: OpenedPdf, number: number): Promise<PageLines> {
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
  page.cleanup();
  const lines = buildLines(spans);
  const text = lines.map((line) => line.text).join("");
  const unmapped = text.match(UNMAPPED)?.length ?? 0;
  return {
    number,
    unmapped,
    height: viewport.height,
    width: viewport.width,
    lines: unmapped > visibleLength(text) * 0.3 ? [] : lines,
  };
}

/** 去掉页码和逐页重复的页眉页脚；重复内容保留第一次出现，它可能写着文档名称。 */
function dropPageFurniture(pages: readonly PageLines[]): void {
  const inMargin = (page: PageLines, line: TextLine) =>
    line.y < page.height * MARGIN_RATIO || line.y > page.height * (1 - MARGIN_RATIO);
  const keyOf = (line: TextLine) => line.text.replace(/\d+/gu, "#").replace(/\s+/gu, "");
  const counts = new Map<string, number>();
  for (const page of pages) {
    const keys = page.lines.filter((line) => inMargin(page, line)).map(keyOf);
    for (const key of new Set(keys)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(3, pages.length / 3);
  const kept = new Set<string>();
  for (const page of pages) {
    page.lines = page.lines.filter((line) => {
      if (!inMargin(page, line)) return true;
      if (PAGE_NUMBER.test(line.text)) return false;
      const key = keyOf(line);
      if ((counts.get(key) ?? 0) < threshold) return true;
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    });
  }
}

async function readMetadataTitle(document: PDFDocumentProxy): Promise<string | null> {
  const metadata = await document.getMetadata().catch(() => null);
  const title: unknown = (metadata?.info as { Title?: unknown } | undefined)?.Title;
  return typeof title === "string" ? usefulTitle(title) : null;
}

export async function parsePdf(bytes: Uint8Array, cmapUrl: URL): Promise<ParsedDocument> {
  const pdf = await openPdf(bytes, cmapUrl);
  const { document } = pdf;
  try {
    const pageCount = Math.min(document.numPages, MAX_PAGES);
    const rawPages: PageLines[] = [];
    for (let number = 1; number <= pageCount; number += 1) {
      rawPages.push(await readPage(pdf, number));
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
    if (emptyPages > 0) builder.warn({ code: "needs-ocr", detail: String(emptyPages) });
    if (document.numPages > MAX_PAGES) {
      builder.warn({ code: "content-truncated", detail: String(document.numPages) });
    }
    const unmapped = rawPages.reduce((sum, page) => sum + page.unmapped, 0);
    if (pdf.missingCMaps.size > 0 || unmapped > total * MAX_UNMAPPED_RATIO) {
      builder.warn({ code: "file-corrupt", detail: String(unmapped) });
    }
    return builder.finish("pdf", await readMetadataTitle(document));
  } finally {
    await document.destroy();
  }
}
