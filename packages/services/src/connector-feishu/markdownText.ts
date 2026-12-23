import { markdownTable } from "#src/connectors/driverKit.js";

/**
 * 把平台上的文字写成 Markdown。会被当成语法的字符一律写成实体：反斜杠转义在表格里会被再转义
 * 一次，读出来就多一个反斜杠；实体在段落、列表和表格里都还原成原来的字。
 */
export function markdownText(value: string): string {
  return value.replace(SPECIAL, entity);
}

const SPECIAL = /[&<>*_`[\]~\\|$]/gu;

/** 一段独立的文字：开头的井号、短横、编号不能变成标题或列表，行首空格不能变成代码。 */
export function markdownParagraph(text: string): string {
  return text
    .trim()
    .replace(LINE_BREAK, "<br>")
    .replace(/^[#+=-]/u, entity)
    .replace(/^(\d+)([.)])/u, (_, digits: string, mark: string) => digits + entity(mark));
}

/** 飞书里 Shift+Enter 的软换行有几种写法。 */
export const LINE_BREAK = /\r\n?|[\n\v\u2028\u2029]/gu;

function entity(character: string): string {
  return `&#${character.charCodeAt(0)};`;
}

/** 围栏要比正文里最长的一串反引号还长。 */
export function markdownCode(content: string): string {
  const longest = Math.max(2, ...(content.match(/`+/gu) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${content}\n${fence}`;
}

/** 从 0 开始，两端都包含。 */
export interface CellRange {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Markdown 表格没有合并单元格，合并的内容要补到每一行，按行读时才知道属于谁：
 * - 向下合并的文字补到每一行；数字只在第一列补，别处补了求和会多算；
 * - 表头向右合并的补到每一列，几层表头写成“上层/下层”；
 * - 第一行整行合并的是表格标题，单独成段。
 * 单元格已经是 Markdown 写法。返回依次排列的段落和表格。
 */
export function mergedTable(
  source: ReadonlyArray<readonly string[]>,
  merges: readonly CellRange[],
): string[] {
  const width = Math.max(0, ...source.map((row) => row.length));
  const rows = source.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ""));
  if (width === 0 || rows.every((row) => row.every((cell) => !cell.trim()))) return [];

  const isTitle = ({ top, bottom, left, right }: CellRange) =>
    top === 0 && bottom === 0 && left === 0 && right === width - 1 && width > 1;
  if (rows.length > 1 && merges.some(isTitle)) {
    const below = merges
      .filter(({ top }) => top > 0)
      .map((range) => ({ ...range, top: range.top - 1, bottom: range.bottom - 1 }));
    const title = markdownParagraph(rows[0]![0]!);
    return [title, ...mergedTable(rows.slice(1), below)].filter(Boolean);
  }

  const depth = headerDepth(merges, rows.length);
  for (const { top, bottom, left, right } of merges) {
    const value = rows[top]?.[left] ?? "";
    if (!value) continue;
    const inHeader = top < depth;
    const down = inHeader || left === 0 || !isNumeric(value) ? bottom : top;
    for (let row = top; row <= Math.min(down, rows.length - 1); row++) {
      const last = inHeader ? Math.min(right, width - 1) : left;
      for (let column = left; column <= last; column++) rows[row]![column] = value;
    }
  }
  const levels = rows.slice(0, depth);
  const header = Array.from({ length: width }, (_, column) =>
    [...new Set(levels.map((row) => row[column]!.trim()))].filter(Boolean).join("/"),
  );
  return [markdownTable([header, ...rows.slice(depth)])];
}

/** 第一行有向右合并的大类时，表头往下占到大类旁边最高的那一格。 */
function headerDepth(merges: readonly CellRange[], rowCount: number): number {
  const first = merges.filter(({ top }) => top === 0);
  if (!first.some(({ left, right }) => right > left)) return 1;
  const depth = Math.max(...first.map(({ bottom }) => bottom + 1));
  return depth < rowCount ? depth : 1;
}

function isNumeric(value: string): boolean {
  const plain = value.trim().replace(DOLLAR, "$");
  return /^[+-]?[¥$€£]?\s*[\d,]*\.?\d+\s*[%％万亿元]?$/u.test(plain);
}

const DOLLAR = entity("$");
