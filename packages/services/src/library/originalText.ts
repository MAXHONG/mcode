import { LibraryError, type LibraryOriginalView } from "@mcode/shared";
import type { ParsedBlock, ParsedDocument } from "#src/library-parse/contract.js";
import { findBlockIndex } from "#src/library-parse/index.js";
import {
  cropTable,
  markdownTablePart,
  renderRow,
  type TablePart,
  tableRowsByBlock,
  withoutTableRules,
} from "./originalTextTable.js";
import { normalizeForSearch, normalizeTerms } from "./searchText.js";

const EXCERPT_RADIUS = 200;
const VIEW_MAX_BLOCKS = 40;
const VIEW_MAX_CHARS = 20_000;
/** 界面一次显示的单段上限；超大的表格只显示定位行附近。 */
const VIEW_MAX_BLOCK_CHARS = 6_000;
const VIEW_ROWS_BEFORE_FOCUS = 5;
const CUT_MARK = "…（本段过长，后面没有显示）";

interface OriginalHit {
  anchor: string;
  section: string | null;
  text: string;
}

interface OriginalSection {
  section: string | null;
  blocks: Array<{ anchor: string; section: string | null; text: string }>;
  nextAnchor: string | null;
}

/** 章节路径，例如“第三章 › 3.2 异常事件”；标题块算作它自己那一节。 */
export function sectionPath(block: ParsedBlock | undefined): string | null {
  return block ? joinPath(pathOf(block)) : null;
}

function pathOf(block: ParsedBlock): readonly string[] {
  return block.kind === "heading" ? [...block.headingPath, block.text] : block.headingPath;
}

function joinPath(path: readonly string[]): string | null {
  return path.join(" › ") || null;
}

/**
 * 核对摘录用的归一化：在搜索归一化之外，再去掉表格写成 Markdown 时才出现的竖线和分隔行，
 * 它们不是原文里的字。
 */
export function normalizeQuote(text: string): string {
  return normalizeForSearch(withoutTableRules(text).replace(/\\?\|/gu, ""));
}

/** 在原文里按关键词查找，命中任一词即可，命中词多的排在前面。 */
export function searchParsed(
  document: ParsedDocument,
  terms: readonly string[],
  limit: number,
): OriginalHit[] {
  const wanted = normalizeTerms(terms);
  if (wanted.length === 0 || limit <= 0) return [];
  const hits: Array<OriginalHit & { score: number }> = [];
  const score = (text: string) => {
    const normalized = normalizeForSearch(text);
    return wanted.filter((term) => normalized.includes(term)).length;
  };

  for (const block of document.blocks) {
    // 表格在下面按行查找，定位更准。
    if (block.kind === "table" && document.tables.length > 0) continue;
    const matched = score(block.text);
    if (matched === 0) continue;
    hits.push({
      anchor: block.anchor,
      section: sectionPath(block),
      text: excerpt(block.text, wanted),
      score: matched,
    });
  }
  for (const table of document.tables) {
    const section = joinPath(table.headingPath) ?? (document.format === "xlsx" ? table.name : null);
    const header = renderRow(table.columns);
    const hitsBefore = hits.length;
    for (const row of table.rows) {
      const matched = score(row.cells.join("\n"));
      if (matched === 0) continue;
      const cells = row.cells.map((cell) => excerpt(cell, wanted));
      hits.push({
        anchor: row.anchor,
        section,
        text: `${header}\n${renderRow(cells)}`,
        score: matched,
      });
    }
    // 只有表名或列名命中时也要能找到这张表，否则会被当成没有相关内容。
    const firstRow = table.rows[0];
    const matched = score([table.name, ...table.columns].join("\n"));
    if (hits.length === hitsBefore && firstRow && matched > 0) {
      hits.push({
        anchor:
          document.blocks[findBlockIndex(document, firstRow.anchor)]?.anchor ?? firstRow.anchor,
        section,
        text: `${table.name}：${header}（共 ${table.rows.length} 行）`,
        score: matched,
      });
    }
  }
  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ anchor, section, text }) => ({ anchor, section, text }));
}

/**
 * 读 anchor 所在的一节（含下级小节），读满 maxChars 为止；从头读时不限于一节。
 * anchor 在长章节的靠后位置时从它稍前处开始，保证请求的内容一定在结果里。
 */
export function sectionText(
  document: ParsedDocument,
  anchor: string | null,
  maxChars: number,
): OriginalSection {
  const { blocks } = document;
  if (blocks.length === 0) return { section: null, blocks: [], nextAnchor: null };
  const focus = anchor === null ? 0 : findBlockIndex(document, anchor);
  if (focus < 0) throw new LibraryError("not-found", "anchor");
  const range = anchor === null ? { start: 0, end: blocks.length } : sectionRange(blocks, focus);

  const output: OriginalSection["blocks"] = [];
  let remaining = maxChars;
  let index = windowStart(blocks, range.start, focus, maxChars);
  const first = index;
  let nextAnchor: string | null = null;
  for (; index < range.end; index += 1) {
    const block = blocks[index]!;
    const section = sectionPath(block);
    const cost = costOf(block);
    if (cost <= remaining) {
      output.push({ anchor: block.anchor, section, text: withoutTableRules(block.text) });
      remaining -= cost;
      continue;
    }
    // 请求的位置和第一段必须给出内容，其余放不下就留到下一次。
    const part = partOf(document, index, anchor, remaining, output.length === 0 || index === focus);
    if (part) {
      output.push({ anchor: part.anchor ?? block.anchor, section, text: part.text });
      nextAnchor = part.nextAnchor;
      index += 1;
    } else {
      nextAnchor = block.anchor;
    }
    break;
  }
  return {
    // 章节名会写进出处，读了好几节时只能写它们共同的上级。
    section:
      anchor === null ? commonPath(blocks.slice(first, index)) : sectionPath(blocks[range.start]),
    blocks: output,
    nextAnchor: nextAnchor ?? blocks[index]?.anchor ?? null,
  };
}

/** 给界面看的原文片段；定位符已经失效时从开头显示，没有任何一段被标为 focused。 */
export function originalView(
  document: ParsedDocument,
  anchor: string | null,
): Omit<LibraryOriginalView, "documentId"> {
  const { blocks } = document;
  const focus = anchor === null ? -1 : findBlockIndex(document, anchor);
  const origin = Math.max(0, focus);
  const last = blocks.length - 1;
  const visibleCost = (index: number) => Math.min(VIEW_MAX_BLOCK_CHARS, costOf(blocks[index]!));

  let from = origin;
  let to = origin;
  let used = blocks.length > 0 ? visibleCost(origin) : 0;
  while (to - from + 1 < VIEW_MAX_BLOCKS && (from > 0 || to < last)) {
    // 前文占三分之一，后文占三分之二。
    const goBack = from > 0 && (to >= last || (origin - from) * 2 <= to - origin);
    const next = goBack ? from - 1 : to + 1;
    used += visibleCost(next);
    if (used > VIEW_MAX_CHARS) break;
    if (goBack) from = next;
    else to = next;
  }

  return {
    section: sectionPath(blocks[origin]),
    blocks: blocks.slice(from, to + 1).map((block, offset) => ({
      anchor: block.anchor,
      kind: block.kind,
      level: block.level,
      text: viewText(document, from + offset, anchor),
      focused: from + offset === focus,
    })),
    hasMoreBefore: from > 0,
    hasMoreAfter: to < last,
  };
}

function viewText(document: ParsedDocument, index: number, anchor: string | null): string {
  const block = document.blocks[index]!;
  if (block.text.length <= VIEW_MAX_BLOCK_CHARS) return block.text;
  const rows = block.kind === "table" ? tableRowsByBlock(document, index).get(index) : undefined;
  if (!rows) return cutText(block.text, VIEW_MAX_BLOCK_CHARS);
  const focusRow = rows.rows.findIndex((row) => row.anchor === anchor);
  const firstRow = Math.max(0, focusRow - VIEW_ROWS_BEFORE_FOCUS);
  return markdownTablePart(rows, firstRow, VIEW_MAX_BLOCK_CHARS);
}

/** 摘录是否仍在原文里；先看定位符附近，再看全文。空摘录不算找到。 */
export function containsQuote(
  document: ParsedDocument,
  anchor: string | null,
  quote: string,
): boolean {
  const wanted = normalizeQuote(quote);
  if (!wanted) return false;
  const contains = (blocks: readonly ParsedBlock[]) =>
    normalizeQuote(blocks.map((block) => block.text).join("\n")).includes(wanted);
  const index = anchor === null ? -1 : findBlockIndex(document, anchor);
  if (index >= 0 && contains(document.blocks.slice(Math.max(0, index - 2), index + 3))) return true;
  return contains(document.blocks);
}

export function isSpreadsheet(document: ParsedDocument): boolean {
  return document.format === "xlsx" || document.format === "csv";
}

/** 除正文外，每段还要写出定位符。 */
function costOf(block: ParsedBlock): number {
  return block.text.length + block.anchor.length + 4;
}

/** anchor 所在的一节：从最近的标题到下一个同级或更高级的标题之前。 */
function sectionRange(
  blocks: readonly ParsedBlock[],
  focus: number,
): { start: number; end: number } {
  let start = focus;
  while (start > 0 && blocks[start]!.kind !== "heading") start -= 1;
  const level = blocks[start]!.kind === "heading" ? (blocks[start]!.level ?? 1) : Infinity;
  const length = blocks
    .slice(start + 1)
    .findIndex((block) => block.kind === "heading" && (block.level ?? 1) <= level);
  return { start, end: length < 0 ? blocks.length : start + 1 + length };
}

function windowStart(
  blocks: readonly ParsedBlock[],
  start: number,
  focus: number,
  maxChars: number,
): number {
  let before = 0;
  for (let index = start; index < focus; index += 1) before += costOf(blocks[index]!);
  const focusCost = costOf(blocks[focus]!);
  if (before <= (maxChars * 3) / 4 && before + focusCost <= maxChars) return start;

  let allowance = Math.min(maxChars / 4, Math.max(0, maxChars - focusCost));
  let index = focus;
  while (index > start && costOf(blocks[index - 1]!) <= allowance) {
    index -= 1;
    allowance -= costOf(blocks[index]!);
  }
  return index;
}

/** 放不下的一段：表格取放得下的行，正文只在必须给内容时截断；返回 null 表示留到下一次。 */
function partOf(
  document: ParsedDocument,
  index: number,
  anchor: string | null,
  maxChars: number,
  required: boolean,
): TablePart | null {
  const block = document.blocks[index]!;
  const rows = block.kind === "table" ? tableRowsByBlock(document, index).get(index) : undefined;
  if (rows) {
    const firstRow = Math.max(
      0,
      rows.rows.findIndex((row) => row.anchor === anchor),
    );
    return cropTable(rows, firstRow, maxChars, required);
  }
  return required ? { anchor: null, text: cutText(block.text, maxChars), nextAnchor: null } : null;
}

function commonPath(blocks: readonly ParsedBlock[]): string | null {
  const paths = blocks.map(pathOf);
  const [first = []] = paths;
  const length = first.findIndex((name, depth) => paths.some((path) => path[depth] !== name));
  return joinPath(length < 0 ? first : first.slice(0, length));
}

function cutText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept = Math.max(0, maxChars - CUT_MARK.length);
  return `${text.slice(0, kept).replace(/[\uD800-\uDBFF]$/u, "")}${CUT_MARK}`;
}

/** 截取第一个命中处前后的文字；文字不长时原样返回。 */
function excerpt(text: string, terms: readonly string[]): string {
  if (text.length <= EXCERPT_RADIUS * 2) return text;
  const at = locateFirst(text, terms);
  const from = Math.max(0, at - EXCERPT_RADIUS);
  const to = Math.min(text.length, at + EXCERPT_RADIUS);
  const body = text.slice(from, to).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "");
  return `${from > 0 ? "…" : ""}${body}${to < text.length ? "…" : ""}`;
}

/** 归一化会改变长度，逐字记录原位置才能指回原文。 */
function locateFirst(text: string, terms: readonly string[]): number {
  let normalized = "";
  const origins: number[] = [];
  let position = 0;
  for (const char of text) {
    const piece = normalizeForSearch(char);
    normalized += piece;
    for (let count = 0; count < piece.length; count += 1) origins.push(position);
    position += char.length;
  }
  const offsets = terms.map((term) => normalized.indexOf(term)).filter((offset) => offset >= 0);
  return offsets.length > 0 ? (origins[Math.min(...offsets)] ?? 0) : 0;
}
