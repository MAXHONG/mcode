import { restoreCjkRadicals } from "../cjkRadicals.js";
import { joinWrapped, visibleLength } from "../textTools.js";

/** 已换算到页面坐标的一段文字；y 是基线，向下为正。 */
export interface TextSpan {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  endsLine: boolean;
}

export interface TextLine {
  text: string;
  left: number;
  right: number;
  y: number;
  size: number;
  /** 含明显的列间距，多半是表格的一行，不能和上下行拼成一段。 */
  hasColumns: boolean;
}

export interface TextParagraph {
  text: string;
  y: number;
  size: number;
  lines: number;
}

/** 列表项和条款开头，前面即使没有空行也另起一段。 */
const PARAGRAPH_START =
  /^(?:第\s*[〇零一二三四五六七八九十百\d]+\s*[编篇章节条部]|[（(]?[一二三四五六七八九十]{1,3}[）)、]|[（(]\d{1,2}[）)]|\d{1,2}(?:\.\d{1,2})*[.．、）)]?\s|\d{1,2}[、．）)]|[-•●■◆▪○◦·*]\s|附\s*(?:件|录))/u;

/** 项目符号多用符号字体，取出来是私有区字符；行首的写成圆点，其余写成占位符，不能让它看起来不存在。 */
function replaceSymbols(text: string): string {
  return text.replace(/^\s*\p{Co}\s*/u, "• ").replace(/\p{Co}/gu, "\uFFFD");
}

/** 单个汉字之间连续出现空格，说明整行被拉开了字距，而不是词之间的空格。 */
const SPREAD_LINE = /(?:^|[\s\p{P}])\p{Script=Han}(?: \p{Script=Han}){2,}(?=[\s\p{P}]|$)/u;

/** 去掉两端对齐和加宽字距造成的空格：“管 理 办 法”“均 已 回 复 。”。 */
function tidySpacing(text: string): string {
  const trimmed = text.trim().replace(/ ?([，。；：、！？（）《》“”]) ?/gu, "$1");
  return SPREAD_LINE.test(trimmed)
    ? trimmed.replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "")
    : trimmed;
}

/** 换了字体的引号常排在整句之外输出，句中对应位置只剩空格；数量对得上时填回去。 */
function fillHoles(spans: readonly TextSpan[]): TextSpan[] {
  const moved = new Set<TextSpan>();
  const filled = spans.map((host) => {
    const end = host.x + host.width;
    const inner = spans.filter((span) => span.x > host.x && span.x + span.width < end);
    if (inner.length === 0 || inner.length !== host.text.split(" ").length - 1) return host;
    for (const span of inner) moved.add(span);
    const pieces = inner.map((span) => span.text);
    return { ...host, text: host.text.replace(/ /gu, () => pieces.shift()!) };
  });
  return filled.filter((_, index) => !moved.has(spans[index]!));
}

function finishLine(spans: readonly TextSpan[]): TextLine | null {
  let text = "";
  let hasColumns = false;
  let previous: TextSpan | null = null;
  // 字体不同的片段不一定按书写顺序输出，同一行里以坐标为准。
  const visible = fillHoles(spans.filter((span) => span.text.trim()).sort((a, b) => a.x - b.x));
  for (const span of visible) {
    // 有的报表把同一串字错开一点画两遍来模拟粗体。
    if (previous?.text === span.text && span.x - previous.x < span.size * 0.2) continue;
    const gap = previous ? span.x - (previous.x + previous.width) : 0;
    if (gap > span.size * 2) {
      hasColumns = true;
      text += "\t";
    } else if (gap > span.size * 0.2) text += " ";
    text += span.text;
    previous = span;
  }
  const tidied = tidySpacing(restoreCjkRadicals(replaceSymbols(text)));
  if (!tidied) return null;
  // 上标、角标字号小，以占字最多的字号为准。
  const main = visible.reduce((best, span) =>
    visibleLength(span.text) > visibleLength(best.text) ? span : best,
  );
  return {
    text: tidied,
    left: visible[0]!.x,
    right: Math.max(...visible.map((span) => span.x + span.width)),
    y: main.y,
    size: main.size,
    hasColumns,
  };
}

/** 按内容顺序把文字拼成行。 */
export function buildLines(spans: readonly TextSpan[]): TextLine[] {
  const lines: TextLine[] = [];
  let current: TextSpan[] = [];
  const flush = () => {
    const line = finishLine(current);
    if (line) lines.push(line);
    current = [];
  };
  for (const span of spans) {
    const previous = current.at(-1);
    const moved =
      previous &&
      span.text.trim() &&
      Math.abs(span.y - previous.y) > Math.max(span.size, previous.size) * 0.5;
    if (moved) flush();
    current.push(span);
    if (span.endsLine) flush();
  }
  flush();
  return lines;
}

/** 小标题常只比正文大一号，差半磅以上就不算同一种字号。 */
function sameSize(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.5;
}

/** 字号相同、行距接近的连续行，段落只在同一组内拼接。 */
function groupLines(lines: readonly TextLine[]): TextLine[][] {
  const groups: TextLine[][] = [];
  for (const line of lines) {
    const previous = groups.at(-1)?.at(-1);
    const step = previous ? line.y - previous.y : 0;
    if (previous && sameSize(previous.size, line.size) && step > 0 && step <= line.size * 2.2)
      groups.at(-1)!.push(line);
    else groups.push([line]);
  }
  return groups;
}

function median(values: readonly number[]): number {
  return values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;
}

/** 下一行的第一个词放不进上一行时，两行才是同一段折行。中文按单字折行。 */
function isWrapped(previous: TextLine, line: TextLine, right: number): boolean {
  const averageWidth = (line.right - line.left) / Math.max(1, line.text.length);
  const firstWord = /^(?:[\x21-\x7E]+|.)/u.exec(line.text)?.[0].length ?? 1;
  const isLatin = /^[\x21-\x7E]/u.test(line.text);
  // 中文行末常留出一两个字的空，避免标点出现在行首。
  const needed = isLatin ? averageWidth * (firstWord + 1) : line.size * 2;
  return previous.right + needed >= right;
}

/** 首行缩进或以编号开头的行另起一段；列表项的后续行本来就缩进，不算。 */
function startsParagraph(
  line: TextLine,
  previous: TextLine,
  paragraph: TextParagraph,
  left: number,
): boolean {
  if (PARAGRAPH_START.test(line.text)) return true;
  const indented = line.left - left > line.size * 1.2 && line.left - previous.left > line.size;
  return indented && !(paragraph.lines === 1 && PARAGRAPH_START.test(paragraph.text));
}

function joinLines(left: string, right: string): string {
  if (/\p{L}-$/u.test(left) && /^\p{Ll}/u.test(right)) return left.slice(0, -1) + right;
  return joinWrapped(left, right);
}

/**
 * 所在栏的右边界：左边对齐、字号相同的行里最靠右的位置。至少两行到达才可信，
 * 否则按左右页边距相同估计，避免把几行短句当成写满的折行。
 */
function columnRight(lines: readonly TextLine[], group: readonly TextLine[], pageWidth: number) {
  const left = Math.min(...group.map((line) => line.left));
  const { size } = group[0]!;
  const rights = lines
    .filter((line) => Math.abs(line.left - left) <= size * 3 && sameSize(line.size, size))
    .map((line) => line.right);
  const right = Math.max(...rights);
  const confirmed = rights.filter((value) => value >= right - size * 1.5).length > 1;
  return { left, right: confirmed ? right : Math.max(right, pageWidth - left - size) };
}

/** 窄于页宽此比例的行不拼接，避免把签名、地址并成一句。 */
const MIN_WIDTH_RATIO = 0.3;

/** 把一页的行还原成段落。 */
export function buildParagraphs(lines: readonly TextLine[], pageWidth: number): TextParagraph[] {
  const paragraphs: TextParagraph[] = [];
  for (const group of groupLines(lines)) {
    const { left, right } = columnRight(lines, group, pageWidth);
    const step = median(group.slice(1).map((line, index) => line.y - group[index]!.y));
    group.forEach((line, index) => {
      const previous = group[index - 1];
      const paragraph = paragraphs.at(-1);
      const continues =
        previous &&
        paragraph &&
        right - left >= pageWidth * MIN_WIDTH_RATIO &&
        !previous.hasColumns &&
        !line.hasColumns &&
        line.y - previous.y <= step * 1.35 &&
        !startsParagraph(line, previous, paragraph, left) &&
        isWrapped(previous, line, right);
      if (continues) {
        paragraph.text = joinLines(paragraph.text, line.text);
        paragraph.lines += 1;
      } else paragraphs.push({ text: line.text, y: line.y, size: line.size, lines: 1 });
    });
  }
  return paragraphs;
}
