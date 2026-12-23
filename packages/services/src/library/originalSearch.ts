import type { ParsedDocument } from "#src/library-parse/contract.js";
import { findBlockIndex } from "#src/library-parse/index.js";
import type { LibraryOriginalHit, LibraryOriginalPassage } from "./catalog.js";
import { joinPath, sectionPath } from "./originalText.js";
import { renderRow } from "./originalTextTable.js";
import { normalizeForSearch, normalizeTerms, singleLine } from "./searchText.js";
import { tableRows } from "./tableRows.js";

const EXCERPT_RADIUS = 200;
/** 不超过这个长度的段落和单元格原样给出。 */
const SHORT_TEXT_CHARS = EXCERPT_RADIUS * 2;
/** 一段里有很多处命中时，最多列出这么多字。 */
const MAX_HIT_CHARS = 1_000;
/** 摘录超过这个长度时只取命中处前后；用户看到的摘录最多 300 字。 */
const QUOTE_CHARS = 240;
const MAX_LEAD_CHARS = 60;
/** 句末标点、英文句号加空格，以及写在同一行里的“2、”“3.”编号。 */
const SENTENCE_BREAK =
  /(?<=[。；;！？!?])|(?<=[\p{L}%)”"]\.)(?=\s)|(?<=\s)(?=\d{1,2}[、．.)）]\s?[^\d\s])/u;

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
    const lines = matchedLines(block.text, wanted);
    total += Math.max(1, lines.length);
    found.push({
      anchor: block.anchor,
      section: sectionPath(block),
      passages: isListed(block.text, lines)
        ? separately(lines, wanted)
        : [
            {
              text: excerpt(block.text, wanted),
              quote: quoteOf(block.text, lines, wanted),
              matches: Math.max(1, lines.length),
            },
          ],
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
      const { passages, count } = rowPassages(header, row.cells, wanted);
      total += count;
      found.push({ anchor: row.anchor, section, passages, score: matched });
    }
    // 只有表名或列名命中时也要能找到这张表，否则会被当成没有相关内容。
    const firstRow = table.rows[0];
    const matched = score([table.name, ...table.columns].join("\n"));
    if (found.length === foundBefore && firstRow && matched > 0) {
      total += 1;
      const text = `${table.name}：${header}（共 ${tableRows(table).records.length} 行）`;
      found.push({
        anchor:
          document.blocks[findBlockIndex(document, firstRow.anchor)]?.anchor ?? firstRow.anchor,
        section,
        passages: [{ text, quote: header, matches: 1 }],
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

/** 整个列表常是一段，周报也常把几件事写在一个单元格里：长文字逐行、逐句找，得到每一处。 */
function matchedLines(text: string, wanted: readonly string[]): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      line.length > SHORT_TEXT_CHARS
        ? line.split(SENTENCE_BREAK).flatMap((part) => cutLong(part, wanted))
        : [line],
    )
    .filter((line) => countTerms(line, wanted) > 0)
    .map((line) => line.trim());
}

/** 没有标点可拆的长句，每次取到第一处命中后面一段为止，剩下的接着找。 */
function cutLong(text: string, wanted: readonly string[]): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > SHORT_TEXT_CHARS && countTerms(rest, wanted) > 0) {
    const end = locateFirst(rest, wanted) + EXCERPT_RADIUS;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...parts, rest];
}

/** 只有一处，或关键词跨行、没有单独命中的一行时，前后文字比单独一句更有用。 */
function isListed(text: string, lines: readonly string[]): boolean {
  return text.length > SHORT_TEXT_CHARS && lines.length > 1;
}

function separately(lines: readonly string[], wanted: readonly string[]): LibraryOriginalPassage[] {
  const passages: LibraryOriginalPassage[] = [];
  let used = 0;
  for (const line of lines) {
    const text = excerpt(line, wanted);
    if (passages.length > 0 && used + text.length > MAX_HIT_CHARS) break;
    passages.push({ text, quote: quoteOf(line, [line], wanted), matches: 1 });
    used += text.length + 1;
  }
  return passages;
}

/** 一行里命中最多的长单元格逐处列出，第一处带上表头和其他单元格；其余情况整行是一条。 */
function rowPassages(
  header: string,
  cells: readonly string[],
  wanted: readonly string[],
): { passages: LibraryOriginalPassage[]; count: number } {
  const lines = cells.map((cell) => matchedLines(cell, wanted));
  const count = Math.max(1, ...lines.map((found) => found.length));
  const listed = lines.findIndex(
    (found, column) => found.length === count && isListed(cells[column]!, found),
  );
  const separate = listed < 0 ? [] : separately(lines[listed]!, wanted);
  const shown = cells.map((cell, column) => {
    if (column === listed) return separate[0]!.text;
    if (!isListed(cell, lines[column]!)) return excerpt(cell, wanted);
    return separately(lines[column]!, wanted)
      .map(({ text }) => text)
      .join("\n");
  });
  const text = `${header}\n${renderRow(shown)}`;
  const whole = cells.map(singleLine).join(" | ");
  const column = listed < 0 ? lines.findIndex((found) => found.length > 0) : listed;
  if (whole.length <= QUOTE_CHARS || column < 0)
    return { passages: [{ text, quote: whole, matches: count }], count };
  // 前面的“第45周 | 运营部”说明是哪一行的。
  const lead = cells.slice(0, column).map(singleLine).join(" | ");
  const withLead = (quote: string) =>
    lead.trim() && lead.length <= MAX_LEAD_CHARS ? `${lead}\n${quote}` : quote;
  if (listed < 0) {
    const quote = withLead(quoteOf(cells[column]!, lines[column]!, wanted));
    return { passages: [{ text, quote, matches: count }], count };
  }
  return {
    passages: separate.map((passage, index) => ({
      ...passage,
      text: index === 0 ? text : passage.text,
      quote: withLead(passage.quote),
    })),
    count,
  };
}

/** 短文字整段作摘录；长文字只摘命中的地方，命中处才不会落在显示的范围以外。 */
function quoteOf(text: string, lines: readonly string[], wanted: readonly string[]): string {
  if (text.length <= QUOTE_CHARS) return text;
  return (lines.length > 0 ? lines : [text])
    .map((line) => excerpt(line, wanted, QUOTE_CHARS / 2))
    .join("\n");
}

/** 截取第一个命中处前后的文字；文字不长时原样返回。 */
function excerpt(text: string, terms: readonly string[], radius = EXCERPT_RADIUS): string {
  if (text.length <= radius * 2) return text;
  const at = locateFirst(text, terms);
  const from = Math.max(0, at - radius);
  const to = Math.min(text.length, at + radius);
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
