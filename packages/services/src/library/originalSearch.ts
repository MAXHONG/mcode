import type { ParsedDocument } from "#src/library-parse/contract.js";
import { findBlockIndex } from "#src/library-parse/index.js";
import type { LibraryOriginalHit } from "./catalog.js";
import { joinPath, sectionPath } from "./originalText.js";
import { renderRow } from "./originalTextTable.js";
import { normalizeForSearch, normalizeTerms } from "./searchText.js";
import { tableRows } from "./tableRows.js";

const EXCERPT_RADIUS = 200;
/** 不超过这个长度的段落和单元格原样给出。 */
const SHORT_TEXT_CHARS = EXCERPT_RADIUS * 2;
/** 一段里有很多处命中时，最多列出这么多字。 */
const MAX_HIT_CHARS = 1_000;

type OriginalHit = Omit<LibraryOriginalHit, "documentId">;

interface OriginalMatches {
  hits: OriginalHit[];
  /** 命中的总处数；hits 受 limit 和篇幅限制，不一定列全。 */
  total: number;
}

/** 在原文里按关键词查找，命中任一词即可，命中词多的排在前面。 */
export function searchParsed(
  document: ParsedDocument,
  terms: readonly string[],
  limit: number,
): OriginalMatches {
  const wanted = normalizeTerms(terms);
  if (wanted.length === 0 || limit <= 0) return { hits: [], total: 0 };
  const found: Array<OriginalHit & { score: number }> = [];
  let total = 0;
  const score = (text: string) => countTerms(text, wanted);

  for (const block of document.blocks) {
    // 表格在下面按行查找，定位更准。
    if (block.kind === "table" && document.tables.length > 0) continue;
    const matched = score(block.text);
    if (matched === 0) continue;
    const { text, listed, count } = matchedText(block.text, wanted);
    total += Math.max(1, count);
    found.push({
      anchor: block.anchor,
      section: sectionPath(block),
      text,
      matches: Math.max(1, listed),
      score: matched,
    });
  }
  for (const table of document.tables) {
    const section = joinPath(table.headingPath) ?? (document.format === "xlsx" ? table.name : null);
    const header = renderRow(table.columns);
    const foundBefore = found.length;
    for (const row of table.rows) {
      const matched = score(row.cells.join("\n"));
      if (matched === 0) continue;
      const cells = row.cells.map((cell) => matchedText(cell, wanted));
      total += Math.max(1, ...cells.map((cell) => cell.count));
      found.push({
        anchor: row.anchor,
        section,
        text: `${header}\n${renderRow(cells.map((cell) => cell.text))}`,
        matches: Math.max(1, ...cells.map((cell) => cell.listed)),
        score: matched,
      });
    }
    // 只有表名或列名命中时也要能找到这张表，否则会被当成没有相关内容。
    const firstRow = table.rows[0];
    const matched = score([table.name, ...table.columns].join("\n"));
    if (found.length === foundBefore && firstRow && matched > 0) {
      total += 1;
      found.push({
        anchor:
          document.blocks[findBlockIndex(document, firstRow.anchor)]?.anchor ?? firstRow.anchor,
        section,
        text: `${table.name}：${header}（共 ${tableRows(table).records.length} 行）`,
        matches: 1,
        score: matched,
      });
    }
  }
  return {
    hits: found
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ score: _score, ...hit }) => hit),
    total,
  };
}

function countTerms(text: string, wanted: readonly string[]): number {
  const normalized = normalizeForSearch(text);
  return wanted.filter((term) => normalized.includes(term)).length;
}

/** 整个列表常是一段，周报也常把几件事写在一个单元格里：长文字逐行、逐句找，列出每一处。 */
function matchedText(
  text: string,
  wanted: readonly string[],
): { text: string; listed: number; count: number } {
  const passages = passagesOf(text).filter((passage) => countTerms(passage, wanted) > 0);
  // 只有一处，或关键词跨行、没有单独命中的一行时，前后文字比单独一句更有用。
  if (text.length <= SHORT_TEXT_CHARS || passages.length <= 1)
    return { text: excerpt(text, wanted), listed: passages.length, count: passages.length };
  const shown: string[] = [];
  let used = 0;
  for (const passage of passages) {
    const line = excerpt(passage.trim(), wanted);
    if (shown.length > 0 && used + line.length > MAX_HIT_CHARS) break;
    shown.push(line);
    used += line.length + 1;
  }
  return { text: shown.join("\n"), listed: shown.length, count: passages.length };
}

function passagesOf(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      line.length > SHORT_TEXT_CHARS ? line.split(/(?<=[。；;！？!?])/u) : [line],
    );
}

/** 截取第一个命中处前后的文字；文字不长时原样返回。 */
function excerpt(text: string, terms: readonly string[]): string {
  if (text.length <= SHORT_TEXT_CHARS) return text;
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
