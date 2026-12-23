import { ESTIMATED_TOKEN_CHAR_DIVISOR } from "@mcode/shared";
import type { ParsedDocument } from "#src/library-parse/contract.js";
import type { LibraryModelInfo } from "./catalog.js";
import { sectionPath } from "./originalText.js";
import { renderRow, tableRowsByBlock } from "./originalTextTable.js";

/** 单篇最多整理的块数，见 spec 第 3 节。 */
const MAX_CHUNKS = 120;

/** 约 12000 个汉字；再大时模型容易漏掉要点，输出也更容易被截断。 */
const MAX_CHUNK_TOKENS = 8_000;
const MIN_CHUNK_TOKENS = 200;
/** 非流式请求输出太长时容易被网关断开。 */
const MAX_OUTPUT_TOKENS = 8_000;
/** 估算误差的余量。 */
const CONTEXT_MARGIN = 0.7;
/** 再对半拆也短于这个长度时不值得重试。 */
const MIN_SPLIT_CHARS = 200;

interface ChunkLine {
  anchor: string;
  /** 与原文一致，核对摘录时直接使用；标题记号只在 renderChunk 里加。 */
  text: string;
  /** 标题级别；不是标题时没有。 */
  level?: number;
  section: string | null;
  /** 表格行所在表的表头；行被分到下一块时要重新告诉模型。 */
  tableHeader?: string;
}

export interface DocumentChunk {
  lines: ChunkLine[];
}

export interface ReadBudget {
  /** 扣除提示词和输出后，资料部分的上限。 */
  inputTokens: number;
  /** 要归纳要点的一块正文的上限；要点和摘录与原文长度相近，所以不能超过输出上限。 */
  chunkTokens: number;
  outputTokens: number;
}

/** 与 CLI 相同的粗略估算，只用来切块，发送时仍由模型判断是否超长。 */
export function estimateTokens(text: string): number {
  const chinese = text.match(/[一-鿿]/gu)?.length ?? 0;
  return Math.ceil((chinese * 2 + text.length - chinese) / ESTIMATED_TOKEN_CHAR_DIVISOR);
}

export function planBudget(model: LibraryModelInfo, promptTokens: number): ReadBudget {
  const outputTokens = Math.max(
    1,
    Math.min(MAX_OUTPUT_TOKENS, model.maxOutputTokens, Math.floor(model.contextWindow * 0.4)),
  );
  const available = (model.contextWindow - outputTokens - promptTokens) * CONTEXT_MARGIN;
  const inputTokens = Math.max(MIN_CHUNK_TOKENS, Math.floor(available));
  const chunkTokens = Math.max(MIN_CHUNK_TOKENS, Math.min(MAX_CHUNK_TOKENS, outputTokens));
  return { inputTokens, chunkTokens: Math.min(inputTokens, chunkTokens), outputTokens };
}

/** 按章节把正文切成互不重叠的块；放得下就不拆开同一章节。 */
export function splitDocument(
  document: ParsedDocument,
  chunkTokens: number,
): { chunks: DocumentChunk[]; truncated: boolean } {
  const chunks: DocumentChunk[] = [];
  let lines: ChunkLine[] = [];
  let used = 0;
  const flush = () => {
    if (lines.length > 0) chunks.push({ lines });
    lines = [];
    used = 0;
  };

  for (const section of sectionsOf(document)) {
    // 多收集一块就能知道有没有超出，不必切完整本书。
    if (chunks.length > MAX_CHUNKS) break;
    const total = section.reduce((sum, line) => sum + lineTokens(line), 0);
    if (used > 0 && used + total > chunkTokens) flush();
    for (const line of section) {
      for (const piece of splitLine(line, chunkTokens)) {
        const cost = lineTokens(piece);
        if (used > 0 && used + cost > chunkTokens) flush();
        lines.push(piece);
        used += cost;
      }
    }
  }
  flush();
  return { chunks: chunks.slice(0, MAX_CHUNKS), truncated: chunks.length > MAX_CHUNKS };
}

/** 对半拆开；已经很短、拆开也没有意义时返回 null。 */
export function halveChunk(chunk: DocumentChunk): [DocumentChunk, DocumentChunk] | null {
  const length = chunk.lines.reduce((sum, line) => sum + line.text.length, 0);
  if (length < MIN_SPLIT_CHARS * 2) return null;
  let index = 0;
  let before = 0;
  while (before + chunk.lines[index]!.text.length <= length / 2) {
    before += chunk.lines[index]!.text.length;
    index += 1;
  }
  const middle = chunk.lines[index]!;
  // 中点落在一段很长的文字里时，从这段中间断开。
  const parts = middle.text.length > length / 2 ? cutInTwo(middle) : null;
  if (parts) {
    return [
      { lines: [...chunk.lines.slice(0, index), parts[0]] },
      { lines: [parts[1], ...chunk.lines.slice(index + 1)] },
    ];
  }
  const at = Math.max(1, index);
  return [{ lines: chunk.lines.slice(0, at) }, { lines: chunk.lines.slice(at) }];
}

/** 给模型看的正文，每行带定位符；从章节或表格中间开始时先说明所在位置。 */
export function renderChunk(chunk: DocumentChunk): string {
  const first = chunk.lines[0];
  return [
    ...(first?.section ? [`（以下内容所在章节：${first.section}）`] : []),
    ...(first?.tableHeader ? [`（接上表，表头：${first.tableHeader}）`] : []),
    ...chunk.lines.map(
      (line) => `[${line.anchor}] ${line.level ? `${"#".repeat(line.level)} ` : ""}${line.text}`,
    ),
  ].join("\n");
}

function* sectionsOf(document: ParsedDocument): Generator<ChunkLine[]> {
  const rowsByBlock = tableRowsByBlock(document);
  let section: ChunkLine[] = [];
  for (const [index, block] of document.blocks.entries()) {
    if (block.kind === "heading" && section.length > 0) {
      yield section;
      section = [];
    }
    const rows = rowsByBlock.get(index);
    const path = sectionPath(block);
    if (block.kind === "table" && rows) {
      const header = renderRow(rows.table.columns);
      section.push({ anchor: block.anchor, text: header, section: path });
      for (const row of rows.rows) {
        section.push({
          anchor: row.anchor,
          text: renderRow(row.cells),
          section: path,
          tableHeader: header,
        });
      }
    } else if (block.text.trim()) {
      const level = block.kind === "heading" ? { level: block.level ?? 1 } : {};
      section.push({ anchor: block.anchor, text: block.text, section: path, ...level });
    }
  }
  if (section.length > 0) yield section;
}

function lineTokens(line: ChunkLine): number {
  return estimateTokens(line.anchor) + estimateTokens(line.text) + 2;
}

function splitLine(line: ChunkLine, maxTokens: number): ChunkLine[] {
  const pieces: ChunkLine[] = [];
  let rest = line;
  while (lineTokens(rest) > maxTokens) {
    // 按全是汉字估算，任何文字都不会超。
    const parts = cutInTwo(rest, Math.floor((maxTokens * ESTIMATED_TOKEN_CHAR_DIVISOR) / 2) - 20);
    if (!parts) break;
    pieces.push(parts[0]);
    rest = parts[1];
  }
  pieces.push(rest);
  return pieces;
}

/** 在 at 之前最近的句末断开，找不到句末就直接断；默认从中间断。 */
function cutInTwo(
  line: ChunkLine,
  at = Math.floor(line.text.length / 2),
): [ChunkLine, ChunkLine] | null {
  const head = line.text.slice(0, at);
  const sentenceEnd = Math.max(
    ...["\n", "。", "；", "！", "？"].map((mark) => head.lastIndexOf(mark)),
  );
  let cut = sentenceEnd > at / 2 ? sentenceEnd + 1 : at;
  if (/[\uD800-\uDBFF]/u.test(line.text[cut - 1] ?? "")) cut -= 1;
  if (cut <= 0 || cut >= line.text.length) return null;
  return [
    { ...line, text: line.text.slice(0, cut) },
    { ...line, text: line.text.slice(cut) },
  ];
}
