import { LIBRARY_LIMITS, parseLibraryDate, type LibraryIssue } from "@mcode/shared";
import type { ParsedDocument, ParsedTable } from "#src/library-parse/contract.js";
import { findBlockIndex } from "#src/library-parse/index.js";
import { estimateTokens } from "./documentChunks.js";
import { chunkFailureCode, type ReadSession } from "./documentReaderRequest.js";
import {
  cardFrom,
  clip,
  MAX_QUOTE_CHARS,
  type ReadDocumentPoint,
  type ReadDocumentResult,
} from "./documentReaderResult.js";
import { singleLine } from "./searchText.js";
import { renderRow } from "./originalTextTable.js";
import { tableMessages, tableReplySchema, type TableReply } from "./readerPrompts.js";
import { parseCellDate } from "./tableQuery.js";
import { tableRows } from "./tableRows.js";

/** 每张表给模型看的样例行数；放不下时依次减少，最后只给列名。 */
const SAMPLE_ROWS = [15, 5, 2, 0];
const MAX_SAMPLE_CELL_CHARS = 60;
/** 列特别多的表，后面的列只影响样例，不影响要点里的列名。 */
const MAX_SAMPLE_COLUMNS = 40;
const MAX_TABLES_TOKENS = 16_000;
/** 表头上方的标题、制表部门、统计口径等说明。 */
const MAX_NOTES_CHARS = 1_000;
const MAX_DATE_SPANS = 2;
const DATE_PROBE_CELLS = 50;

interface DateSpan {
  column: string;
  from: string;
  to: string;
  count: number;
}

interface TableFacts {
  table: ParsedTable;
  dates: DateSpan[];
}

/**
 * 表格文件不逐行归纳：模型只看表头和样例，说明每张表记录什么；
 * 行数、列名和日期起止由程序统计后写进要点。
 */
export async function readTables(session: ReadSession): Promise<ReadDocumentResult> {
  const { input } = session;
  const facts = input.parsed.tables
    .filter((table) => table.columns.length > 0)
    .map((table) => ({ table, dates: dateSpans(table) }));
  input.onProgress(0, 1);
  const described = await describeTables(session, facts);
  const abouts = new Map(
    described.reply?.tables.flatMap((entry) =>
      entry?.about ? [[entry.table, singleLine(entry.about)] as const] : [],
    ),
  );
  const points = facts.flatMap((fact, index) =>
    tableRows(fact.table).records.length > 0
      ? tablePoints(input.parsed, fact, abouts.get(index + 1))
      : [],
  );
  input.onProgress(1, 1);
  return {
    card: cardFrom(
      described.reply?.card ?? null,
      input,
      facts
        .map(
          (fact) =>
            `${tableLabel(input.parsed, fact.table)}：${tableRows(fact.table).records.length} 行`,
        )
        .join("；"),
    ),
    points,
    issue: described.issue ?? input.parsed.warnings[0] ?? null,
  };
}

async function describeTables(
  session: ReadSession,
  facts: readonly TableFacts[],
): Promise<{ reply: TableReply | null; issue: LibraryIssue | null }> {
  const notes = notesOf(session.input.parsed);
  const maxTokens = Math.min(MAX_TABLES_TOKENS, session.budget.inputTokens) - estimateTokens(notes);
  for (const sampleRows of SAMPLE_ROWS) {
    const tables = describeForModel(facts, sampleRows, maxTokens);
    if (!tables) continue;
    const text = notes ? `表格以外的说明文字：\n${notes}\n\n${tables}` : tables;
    try {
      const reply = await session.ask(tableMessages(session.context, text), tableReplySchema);
      return { reply, issue: null };
    } catch (error) {
      const code = chunkFailureCode(error);
      if (code === "too-long") continue;
      // 行数和列名不靠模型，说明写不出来时仍保留；其他错误交给队列稍后重试。
      if (code === "invalid-output") return { reply: null, issue: { code } };
      throw error;
    }
  }
  return { reply: null, issue: { code: "too-long" } };
}

function notesOf(document: ParsedDocument): string {
  const notes = document.blocks
    .filter((block) => block.kind !== "table")
    .map((block) => block.text);
  return clip(notes.join("\n"), MAX_NOTES_CHARS);
}

/** 超出篇幅时返回 null，由调用方减少样例；没有样例可减时只写放得下的前几张表。 */
function describeForModel(
  facts: readonly TableFacts[],
  sampleRows: number,
  maxTokens: number,
): string | null {
  const parts: string[] = [];
  let used = 0;
  for (const [index, { table, dates }] of facts.entries()) {
    const columns = table.columns.slice(0, MAX_SAMPLE_COLUMNS);
    const { records } = tableRows(table);
    const sample = records
      .slice(0, sampleRows)
      .map((row) =>
        renderRow(
          row.cells
            .slice(0, MAX_SAMPLE_COLUMNS)
            .map((cell) => clip(singleLine(cell), MAX_SAMPLE_CELL_CHARS)),
        ),
      );
    const part = [
      `表 ${index + 1}：${table.name}，共 ${records.length} 行数据`,
      ...dates.map((span) => `“${span.column}”列：${span.from} 至 ${span.to}`),
      `列名：${renderRow(columns.map((column) => clip(column, MAX_SAMPLE_CELL_CHARS)))}`,
      ...(sample.length > 0 ? [`前 ${sample.length} 行样例：`, ...sample] : []),
    ].join("\n");
    used += estimateTokens(part) + 2;
    if (used > maxTokens) {
      if (sampleRows > 0) return null;
      break;
    }
    parts.push(part);
  }
  return parts.join("\n\n") || null;
}

function tablePoints(
  document: ParsedDocument,
  { table, dates }: TableFacts,
  about: string | undefined,
): ReadDocumentPoint[] {
  const label = tableLabel(document, table);
  const count = `${table.truncated ? "超出读取上限，只读到前" : "共"} ${tableRows(table).records.length} 行数据`;
  const headerBlock = document.blocks[findBlockIndex(document, table.rows[0]!.anchor)];
  const source = {
    department: null,
    section: document.format === "xlsx" ? table.name : null,
    anchor: headerBlock?.anchor ?? null,
    quote: clip(table.columns.join(" | "), MAX_QUOTE_CHARS),
  };
  return [
    {
      ...source,
      text: clip(
        `${label}${about ? `：${about.replace(/[。.]$/u, "")}` : ""}。${count}，列名：${table.columns.join("、")}。`,
        LIBRARY_LIMITS.maxPointChars,
      ),
      date: null,
    },
    ...dates.map((span) => ({
      ...source,
      text: `${label}的“${span.column}”列从 ${span.from} 到 ${span.to}，${count}，其中 ${span.count} 行填了日期。`,
      date: parseLibraryDate(`${span.from} 至 ${span.to}`),
    })),
  ];
}

function tableLabel(document: ParsedDocument, table: ParsedTable): string {
  return document.format === "xlsx" ? `工作表“${table.name}”` : "表格";
}

/** 日期列的起止。先看前面一些单元格是不是日期，避免对所有列逐格识别。 */
function dateSpans(table: ParsedTable): DateSpan[] {
  const { records } = tableRows(table);
  const spans: DateSpan[] = [];
  for (const [column, name] of table.columns.entries()) {
    if (spans.length === MAX_DATE_SPANS) break;
    const probe: string[] = [];
    for (const row of records) {
      if (row.cells[column]?.trim()) probe.push(row.cells[column]);
      if (probe.length === DATE_PROBE_CELLS) break;
    }
    if (probe.length === 0 || probe.filter(isWrittenDate).length < probe.length * 0.6) continue;
    const span = { column: name, from: "9999", to: "", count: 0 };
    for (const row of records) {
      const cell = row.cells[column] ?? "";
      const date = isWrittenDate(cell) ? parseCellDate(cell) : null;
      if (!date) continue;
      span.count += 1;
      if (date.from < span.from) span.from = date.from;
      if (date.to > span.to) span.to = date.to;
    }
    if (span.count > 0) spans.push(span);
  }
  return spans;
}

/** 只写了四位数字或“2026.5”的列可能是数量、金额，不当作日期列。 */
function isWrittenDate(cell: string): boolean {
  return /^\s*\d{4}(?:\s*[-/年]|\.\d{1,2}\.)/u.test(cell.normalize("NFKC"));
}
