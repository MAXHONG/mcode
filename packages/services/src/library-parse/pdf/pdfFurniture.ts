import type { TextLine } from "./pdfLines.js";

interface FurniturePage {
  number: number;
  height: number;
  lines: TextLine[];
}

interface MarginLine {
  page: number;
  numbers: number[];
  /** 哪些数字写在页码的位置。 */
  slots: boolean[];
}

/** 页眉页脚所在的上下边缘占页高的比例。Excel 默认页边距更窄，表格首尾的数据行也会落进来。 */
const MARGIN_RATIO = 0.09;
const PAGE_LABEL =
  /^[-—–\s]*(?:第\s*\d+\s*页|page\s*\d+)(?:\s*(?:\/|of|[，,]?\s*共)\s*\d+\s*(?:页)?)?[-—–\s]*$/iu;

/**
 * “第 5 页”“page 5”“5 / 12”“- 5 -”，或者与其余文字隔开一段空白，才是页码的写法。
 * “值班日志 2026年11月5日”“5号楼巡检记录”每页加一的是内容。
 */
const SLOT_BEFORE = /(?:^\s*|\t\s*|第\s*|\bpage\s*|(?:^|\s)[-—–]\s*)$/iu;
/** 页脚常把页码接在单位名称后面，只隔一个空格；标题“值班日志 5”在页面上方，不算。 */
const FOOTER_SLOT_BEFORE = /\s$/u;
const SLOT_AFTER = /^\s*(?:$|\t|页|\/\s*\d|of\b|[-—–](?:\s|$))/iu;

function pageNumberSlots(text: string, isFooter: boolean): boolean[] {
  return [...text.matchAll(/\d+/gu)].map(({ 0: digits, index }) => {
    const before = text.slice(0, index);
    const after = text.slice(index + digits.length);
    if (isFooter && !after.trim() && FOOTER_SLOT_BEFORE.test(before)) return true;
    return SLOT_BEFORE.test(before) && SLOT_AFTER.test(after);
  });
}

/** 除页码外完全相同：每个数字要么每页都一样，要么写在页码的位置并随页号同步增加。 */
function differsOnlyByPageNumber(lines: readonly MarginLine[]): boolean {
  const [first] = lines;
  if (!first || new Set(lines.map((line) => line.page)).size !== lines.length) return false;
  return first.numbers.every((value, position) =>
    lines.every((line) => {
      const change = line.numbers[position]! - value;
      return change === 0 || (first.slots[position]! && change === line.page - first.page);
    }),
  );
}

const BARE_NUMBER = /^[-—–\s]*(\d+)(?:\s*\/\s*\d+)?[-—–\s]*$/u;

/** 页边单独的数字：与另一页同步增加，或只出现一次但等于页号时，才是页码。附录常从 1 重新编号。 */
function isPageNumber(text: string, page: number, sameShape: readonly MarginLine[]): boolean {
  const number = BARE_NUMBER.exec(text)?.[1];
  if (!number) return false;
  const offset = Number(number) - page;
  if (sameShape.length === 1) return offset === 0;
  return sameShape.some((line) => line.page !== page && line.numbers[0]! - line.page === offset);
}

/**
 * 去掉页码和逐页重复的页眉页脚；重复内容保留第一次出现，它可能写着文档名称。
 * 只有内容完全相同或只差页码的才算重复：数字不同的行是数据，不能因为写法像就删掉。
 */
export function dropPageFurniture(pages: readonly FurniturePage[]): void {
  const inMargin = (page: FurniturePage, line: TextLine) =>
    line.y < page.height * MARGIN_RATIO || line.y > page.height * (1 - MARGIN_RATIO);
  const textOf = (line: TextLine) => line.text.replace(/\s+/gu, " ").trim();
  const shapeOf = (line: TextLine) => textOf(line).replace(/\d+/gu, "#");
  const byText = new Map<string, Set<number>>();
  const byShape = new Map<string, MarginLine[]>();
  for (const page of pages) {
    for (const line of page.lines) {
      if (!inMargin(page, line)) continue;
      const text = textOf(line);
      const numbers = [...text.matchAll(/\d+/gu)].map(([digits]) => Number(digits));
      byText.set(text, (byText.get(text) ?? new Set()).add(page.number));
      const isFooter = line.y > page.height * (1 - MARGIN_RATIO);
      const entry = { page: page.number, numbers, slots: pageNumberSlots(line.text, isFooter) };
      const same = byShape.get(shapeOf(line));
      if (same) same.push(entry);
      else byShape.set(shapeOf(line), [entry]);
    }
  }
  const threshold = Math.max(3, pages.length / 3);
  const numbered = new Set(
    [...byShape].flatMap(([shape, lines]) =>
      shape.includes("#") && differsOnlyByPageNumber(lines) ? [shape] : [],
    ),
  );
  const kept = new Set<string>();
  for (const page of pages) {
    page.lines = page.lines.filter((line) => {
      if (!inMargin(page, line)) return true;
      const text = textOf(line);
      const shape = shapeOf(line);
      if (PAGE_LABEL.test(text)) return false;
      const same = byShape.get(shape)!;
      if (isPageNumber(text, page.number, same)) return false;
      const repeats = numbered.has(shape) ? same.length : byText.get(text)!.size;
      if (repeats < threshold) return true;
      const key = numbered.has(shape) ? shape : text;
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    });
  }
}
