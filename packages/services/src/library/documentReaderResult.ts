import {
  LIBRARY_LIMITS,
  parseLibraryDate,
  type LibraryDate,
  type LibraryIssue,
  type LibraryPoint,
} from "@mcode/shared";
import type { ParsedDocument } from "#src/library-parse/contract.js";
import type { DocumentChunk } from "./documentChunks.js";
import { normalizeQuote } from "./originalText.js";
import { pointSchema, type CardDraft } from "./readerPrompts.js";
import { normalizeForSearch } from "./searchText.js";

export interface ReadDocumentInput {
  documentId: string;
  fileName: string;
  sourceModifiedAt: number;
  parsed: ParsedDocument;
  rules: readonly string[];
  knownDepartments: readonly string[];
  signal: AbortSignal;
  onProgress(done: number, total: number): void;
}

interface ReadDocumentCard {
  title: string;
  summary: string;
  docType: string | null;
  department: string | null;
  date: LibraryDate | null;
  keywords: string[];
}

export type ReadDocumentPoint = Pick<
  LibraryPoint,
  "text" | "date" | "department" | "section" | "anchor" | "quote"
>;

export interface ReadDocumentResult {
  card: ReadDocumentCard;
  points: ReadDocumentPoint[];
  issue: LibraryIssue | null;
}

const MAX_NAME_CHARS = 60;
export const MAX_QUOTE_CHARS = 200;
/** 更短的摘录在哪里都能找到，不能证明什么；除非原文这一行本来就这么短。 */
const MIN_QUOTE_CHARS = 6;

export interface PointCollector {
  readonly points: ReadDocumentPoint[];
  /** 摘录对不上原文或格式不对而丢弃的条数。 */
  readonly dropped: number;
  /** 核对并收下一块的要点，返回这一块新增的要点。 */
  add(chunk: DocumentChunk, drafts: readonly unknown[]): ReadDocumentPoint[];
}

export function createPointCollector(knownDepartments: readonly string[]): PointCollector {
  const points: ReadDocumentPoint[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  return {
    points,
    get dropped() {
      return dropped;
    },
    add(chunk, drafts) {
      const locate = quoteLocator(chunk);
      const added: ReadDocumentPoint[] = [];
      for (const candidate of drafts) {
        const draft = pointSchema.safeParse(candidate).data;
        // 标题前的 # 是给模型看的记号，不是原文。
        const quote = draft?.quote.replace(/^#{1,9}\s+/u, "") ?? "";
        const line = draft && locate(quote, draft.at);
        if (!draft || !line) {
          dropped += 1;
          continue;
        }
        const point: ReadDocumentPoint = {
          text: clip(draft.text, LIBRARY_LIMITS.maxPointChars),
          date: parseLibraryDate(draft.date),
          department: departmentName(draft.department, knownDepartments),
          section: line.section,
          anchor: line.anchor,
          quote: clip(quote, MAX_QUOTE_CHARS),
        };
        // 不同位置的两条记录文字可以完全相同，不能合并成一条，否则数量会变少。
        const key = `${line.anchor}\n${normalizeForSearch(quote)}\n${normalizeForSearch(point.text)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        added.push(point);
      }
      points.push(...added);
      return added;
    },
  };
}

/** 模型没给出的字段用文档自带标题、文件名和备用小结补上。 */
export function cardFrom(
  draft: CardDraft | null,
  input: Pick<ReadDocumentInput, "fileName" | "parsed" | "knownDepartments">,
  fallbackSummary: string,
): ReadDocumentCard {
  const title =
    singleLine(draft?.title) || singleLine(input.parsed.title) || baseName(input.fileName);
  const keywords = new Map<string, string>();
  for (const keyword of draft?.keywords ?? []) {
    if (typeof keyword !== "string") continue;
    const text = clip(singleLine(keyword), MAX_NAME_CHARS);
    if (text) keywords.set(normalizeForSearch(text), text);
  }
  return {
    title: clip(title, LIBRARY_LIMITS.maxTitleChars),
    summary: clip(draft?.summary || fallbackSummary, LIBRARY_LIMITS.maxSummaryChars),
    docType: clip(singleLine(draft?.docType), MAX_NAME_CHARS) || null,
    department: departmentName(draft?.department ?? null, input.knownDepartments),
    date: parseLibraryDate(draft?.date),
    keywords: [...keywords.values()].slice(0, LIBRARY_LIMITS.maxKeywords),
  };
}

/** 截断时不留下半个字符。 */
export function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text
    .slice(0, maxChars)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd();
}

export function singleLine(text: string | null | undefined): string {
  return text?.replace(/\s+/gu, " ").trim() ?? "";
}

/** 同一个部门沿用资料库里已有的写法，否则按部门筛选会分成两份。 */
function departmentName(name: string | null, known: readonly string[]): string | null {
  const text = clip(singleLine(name), MAX_NAME_CHARS);
  if (!text) return null;
  const normalized = normalizeForSearch(text);
  return known.find((candidate) => normalizeForSearch(candidate) === normalized) ?? text;
}

function baseName(fileName: string): string {
  return singleLine(fileName.replace(/\.[^.]+$/u, "")) || singleLine(fileName);
}

/**
 * 在这一块原文里找摘录，返回它开始的那一行；找不到说明是模型编的。
 * 多处都有时优先用模型给的定位符，给错的定位符由程序改正。
 */
function quoteLocator(chunk: DocumentChunk) {
  let text = "";
  const starts = chunk.lines.map((line) => {
    const start = text.length;
    text += normalizeQuote(line.text);
    return start;
  });
  return (quote: string, at: string | null) => {
    const wanted = normalizeQuote(quote);
    if (!wanted) return null;
    const anchor = at?.replace(/^\[|\]$/gu, "").trim();
    let first: DocumentChunk["lines"][number] | null = null;
    let line = 0;
    for (let found = text.indexOf(wanted); found >= 0; found = text.indexOf(wanted, found + 1)) {
      while (line + 1 < starts.length && starts[line + 1]! <= found) line += 1;
      const wholeLine =
        found === starts[line] && found + wanted.length === (starts[line + 1] ?? text.length);
      if (wanted.length < MIN_QUOTE_CHARS && !wholeLine) continue;
      const current = chunk.lines[line]!;
      if (current.anchor === anchor) return current;
      first ??= current;
    }
    return first;
  };
}
