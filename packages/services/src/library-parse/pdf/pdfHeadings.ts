import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { inferHeadingLevels } from "../headingRules.js";
import { singleLine, visibleLength } from "../textTools.js";
import type { TextParagraph } from "./pdfLines.js";

const MAX_BOOKMARKS = 2_000;
const MAX_HEADING_CHARS = 60;
const MAX_SIZE_LEVELS = 4;
/** 演示文稿导出时自动生成的书签，不是章节。 */
const PLACEHOLDER = /^(?:page|slide|幻灯片|第)?\s*\d+\s*(?:页)?$/iu;

export interface PdfPage {
  number: number;
  paragraphs: TextParagraph[];
}

export interface PdfHeading {
  level: number;
  /** 书签在正文里找不到对应文字时，插在 before 之前。 */
  text: string;
}

/** 每页的标题：at 是段落下标，inserted 表示正文里没有这行，需要补一个标题。 */
export interface HeadingPlan {
  at: number;
  heading: PdfHeading;
  inserted: boolean;
}

interface Bookmark {
  page: number;
  /** 目标位置距页面顶部的距离；书签没有写时为 null。 */
  y: number | null;
  level: number;
  title: string;
}

type OutlineItem = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>[number];

async function resolveBookmark(
  document: PDFDocumentProxy,
  item: OutlineItem,
  level: number,
): Promise<Bookmark | null> {
  const title = singleLine(item.title);
  if (!title || PLACEHOLDER.test(title)) return null;
  try {
    const target =
      typeof item.dest === "string" ? await document.getDestination(item.dest) : item.dest;
    const reference: unknown = target?.[0];
    if (reference === null || reference === undefined) return null;
    const page =
      typeof reference === "number"
        ? reference + 1
        : (await document.getPageIndex(reference as Parameters<typeof document.getPageIndex>[0])) +
          1;
    const kind = (target?.[1] as { name?: string } | undefined)?.name;
    const top: unknown = kind === "XYZ" ? target?.[3] : kind === "FitH" ? target?.[2] : null;
    if (typeof top !== "number") return { page, y: null, level, title };
    const viewport = (await document.getPage(page)).getViewport({ scale: 1 });
    return { page, y: viewport.convertToViewportPoint(0, top)[1] as number, level, title };
  } catch {
    // 指向已删除页面的书签很常见，忽略这一条即可。
    return null;
  }
}

async function readBookmarks(document: PDFDocumentProxy): Promise<Bookmark[]> {
  const bookmarks: Bookmark[] = [];
  const visit = async (items: readonly OutlineItem[], level: number): Promise<void> => {
    for (const item of items) {
      if (bookmarks.length >= MAX_BOOKMARKS) return;
      const bookmark = await resolveBookmark(document, item, level);
      if (bookmark) bookmarks.push(bookmark);
      await visit(item.items, level + 1);
    }
  };
  await visit((await document.getOutline()) ?? [], 1);
  return bookmarks;
}

const comparable = (text: string) => text.replace(/\s+/gu, "").normalize("NFKC").toLowerCase();

/** 在正文里找到书签对应的标题行；找不到时按书签位置补一个标题。 */
function placeBookmarks(
  pages: readonly PdfPage[],
  bookmarks: readonly Bookmark[],
): Map<number, HeadingPlan[]> {
  const plans = new Map<number, HeadingPlan[]>();
  const byNumber = new Map(pages.map((page) => [page.number, page]));
  for (const { page: number, y, level, title } of bookmarks) {
    const page = byNumber.get(number);
    if (!page) continue;
    const used = new Set(
      plans
        .get(number)
        ?.filter((plan) => !plan.inserted)
        .map((plan) => plan.at),
    );
    const wanted = comparable(title);
    const matched = page.paragraphs.findIndex((paragraph, index) => {
      const text = comparable(paragraph.text);
      // 书签有时不含编号，正文写作“2.1 差旅标准”，书签只有“差旅标准”。
      const same = text === wanted || (text.length <= wanted.length + 10 && text.endsWith(wanted));
      return same && !used.has(index);
    });
    const below = y === null ? 0 : page.paragraphs.findIndex((paragraph) => paragraph.y >= y - 1);
    const plan =
      matched >= 0
        ? { at: matched, inserted: false }
        : { at: below < 0 ? page.paragraphs.length : below, inserted: true };
    const text = matched >= 0 ? page.paragraphs[matched]!.text : title;
    plans.set(number, [...(plans.get(number) ?? []), { ...plan, heading: { level, text } }]);
  }
  for (const list of plans.values()) list.sort((a, b) => a.at - b.at);
  return plans;
}

/** 正文字号：占字最多的那一种。 */
function bodySize(paragraphs: readonly TextParagraph[]): number {
  const weights = new Map<number, number>();
  for (const { size, text } of paragraphs) {
    const rounded = Math.round(size * 2) / 2;
    weights.set(rounded, (weights.get(rounded) ?? 0) + visibleLength(text));
  }
  return [...weights].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [0, 0])[0];
}

/** 没有书签时按字号推断：独立成段、明显比正文大的短行是标题。 */
function levelsBySize(paragraphs: readonly TextParagraph[]): Array<number | null> {
  const body = bodySize(paragraphs);
  const sizes = paragraphs.map(({ text, size, lines }) => {
    const candidate =
      size >= body * 1.12 &&
      lines <= 2 &&
      text.length <= MAX_HEADING_CHARS &&
      /\p{L}/u.test(text) &&
      !/[。；;，,\t]/u.test(text);
    return candidate ? Math.round(size) : null;
  });
  const ranked = [...new Set(sizes.filter((size) => size !== null))].sort((a, b) => b - a);
  return sizes.map((size) =>
    size === null ? null : Math.min(ranked.indexOf(size) + 1, MAX_SIZE_LEVELS),
  );
}

/** 确定标题：有书签就用书签，否则按字号和“第X章”“1.1”等编号写法推断。 */
export async function planHeadings(
  document: PDFDocumentProxy,
  pages: readonly PdfPage[],
): Promise<Map<number, HeadingPlan[]>> {
  const bookmarks = await readBookmarks(document);
  if (bookmarks.length > 0) return placeBookmarks(pages, bookmarks);
  const paragraphs = pages.flatMap((page) => page.paragraphs);
  const bySize = levelsBySize(paragraphs);
  const deepest = bySize.reduce<number>((max, level) => Math.max(max, level ?? 0), 0);
  // 公文里只有总标题字号大，“一、”和正文同号，按编号写法补在字号标题的下一级。
  const byNumber = inferHeadingLevels(paragraphs.map(({ text }) => text));
  const levels = bySize.map((level, index) => {
    const inferred = byNumber[index];
    return level ?? (inferred ? deepest + inferred : null);
  });
  const plans = new Map<number, HeadingPlan[]>();
  let position = 0;
  for (const page of pages) {
    const list = page.paragraphs.flatMap((paragraph, at): HeadingPlan[] => {
      const level = levels[position + at];
      return level ? [{ at, inserted: false, heading: { level, text: paragraph.text } }] : [];
    });
    if (list.length > 0) plans.set(page.number, list);
    position += page.paragraphs.length;
  }
  return plans;
}
