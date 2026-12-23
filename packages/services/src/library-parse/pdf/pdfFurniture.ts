import type { TextLine } from "./pdfLines.js";

interface FurniturePage {
  number: number;
  height: number;
  lines: TextLine[];
}

interface MarginLine {
  page: number;
  numbers: number[];
}

/** 页眉页脚所在的上下边缘占页高的比例。Excel 默认页边距更窄，表格首尾的数据行也会落进来。 */
const MARGIN_RATIO = 0.09;
const PAGE_LABEL =
  /^[-—–\s]*(?:第\s*\d+\s*页|page\s*\d+)(?:\s*(?:\/|of|[，,]?\s*共)\s*\d+\s*(?:页)?)?[-—–\s]*$/iu;

/** 除页码外完全相同：每个数字要么每页都一样，要么随页号同步增加。 */
function differsOnlyByPageNumber(lines: readonly MarginLine[]): boolean {
  const [first] = lines;
  if (!first || new Set(lines.map((line) => line.page)).size !== lines.length) return false;
  return first.numbers.every((value, position) =>
    lines.every((line) => {
      const change = line.numbers[position]! - value;
      return change === 0 || change === line.page - first.page;
    }),
  );
}

const BARE_NUMBER = /^[-—–\s]*#(?:\s*\/\s*#)?[-—–\s]*$/u;

/** 页边单独的数字：随页号增加，或只出现一次但等于页号时，才是页码。 */
function isPageNumber(shape: string, lines: readonly MarginLine[]): boolean {
  if (!BARE_NUMBER.test(shape)) return false;
  const [first] = lines;
  if (lines.length === 1) return first!.numbers[0] === first!.page;
  return lines.every((line) => line.numbers[0]! - line.page === first!.numbers[0]! - first!.page);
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
      const entry = { page: page.number, numbers };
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
      if (isPageNumber(shape, same)) return false;
      const repeats = numbered.has(shape) ? same.length : byText.get(text)!.size;
      if (repeats < threshold) return true;
      const key = numbered.has(shape) ? shape : text;
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    });
  }
}
