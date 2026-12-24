import type { AssistantSkipReason, EditColumnType } from "@mcode/shared";
import type { EditChange, EditValue } from "#src/connectors/editingData.js";
import { toCellValue, VALUE_FORMATS } from "./cellValues.js";
import type { LabeledBlock, OpenDocument, TextSnapshot } from "./documentBook.js";
import type { PlaceMark } from "./documentStore.js";
import { type GridSnapshot, type LabeledRow, locateRow, matchColumn } from "./gridSnapshot.js";
import { plainRef } from "./labels.js";
import type { ItemWork } from "./planStore.js";
import { columnText, headLine, rowLines } from "./readingTools.js";
import { clipText } from "./resultText.js";
import {
  parseToolInput,
  type ToolName,
  WRITE_ROWS_TOOLS,
  WRITE_TEXT_TOOLS,
} from "./toolSchemas.js";

type Work<Kind extends ItemWork["kind"]> = Extract<ItemWork, { kind: Kind }>;
type FindMark = (seen: PlaceMark) => Promise<PlaceMark>;

/** 交给模型写的一批：给它看什么、收下它写的、哪几处没有写。 */
export interface WriteBatch {
  tools: readonly ToolName[];
  /** 还在文档里、交给模型写的有几处。 */
  size: number;
  /** 有几行或几段，和它们现在的内容。 */
  what: string;
  lines: string[];
  /** 返回写得不对的地方，说给模型听；对的收下。 */
  accept(input: unknown): string[];
  /** 一处都没有写的编号。 */
  missing(): string[];
  result(): { targets: number[]; change: EditChange | null };
  /** 收下了的为 null。 */
  reasonFor(target: number, columnId: string | null): Missing | null;
}

interface Missing {
  reason: AssistantSkipReason;
  expects?: EditColumnType;
}

/** snapshot 为 null 是整张表都不在了。 */
export async function rowsBatch(
  document: OpenDocument,
  work: Work<"write-rows">,
  targets: readonly number[],
  snapshot: GridSnapshot | null,
  latest: FindMark,
): Promise<WriteBatch> {
  const entries = new Map<string, { target: number; row: LabeledRow }>();
  for (const target of targets) {
    const { rowId, seen } = work.rows[target]!;
    const now = await latest({ gridId: work.gridId, id: rowId, mark: seen });
    const row = snapshot && locateRow(snapshot.rows, now);
    if (row) entries.set(row.label, { target, row });
  }
  const columns = work.columns.flatMap(
    ({ id }) => snapshot?.columns.find((column) => column.id === id) ?? [],
  );
  const written = new Map<number, Map<string, EditValue>>();
  const invalid = new Map<string, EditColumnType>();
  const accept = (label: string, cells: ReadonlyArray<{ column: string; value: string }>) => {
    const entry = entries.get(plainRef(label));
    if (!entry) return [`第 ${clipText(label, 20)} 行不在这一批里，没有收。`];
    const problems: string[] = [];
    for (const { column: name, value } of cells) {
      const column = matchColumn(columns, name);
      if (!column) {
        problems.push(`只写列出来的那 ${columns.length} 列，“${clipText(name, 30)}”没有收。`);
        continue;
      }
      if (value.trim() === "") continue;
      const converted = toCellValue(value, column, {
        kind: document.kind,
        snapshot: snapshot!,
        findRow: (other) => snapshot!.rows.find((row) => row.label === other) ?? null,
      });
      const key = `${entry.target} ${column.id}`;
      if ("expects" in converted) {
        invalid.set(key, converted.expects);
        const position = columns.indexOf(column) + 1;
        problems.push(
          `第 ${entry.row.label} 行、要写的第 ${position} 列，要写${VALUE_FORMATS[converted.expects]}。`,
        );
        continue;
      }
      invalid.delete(key);
      const values = written.get(entry.target) ?? new Map<string, EditValue>();
      written.set(entry.target, values.set(column.id, converted.value));
    }
    return problems;
  };
  return {
    tools: WRITE_ROWS_TOOLS,
    size: columns.length > 0 ? entries.size : 0,
    what: `${entries.size} 行`,
    lines: snapshot
      ? [
          `要写的列：${columns.map(columnText).join("；")}`,
          headLine(document, snapshot.columns),
          ...rowLines(
            [...entries.values()].map(({ row }) => row),
            snapshot.columns,
          ),
        ]
      : [],
    accept: (value) => {
      const parsed = parseToolInput("write_rows", value);
      if (!parsed.ok) return [parsed.problem];
      return parsed.input.rows.flatMap(({ row, set }) => accept(row, set));
    },
    missing: () =>
      [...entries.values()].flatMap(({ target, row }) =>
        written.has(target) ? [] : [`第 ${row.label} 行`],
      ),
    result: () => {
      const kept = [...entries.values()]
        .filter(({ target }) => written.has(target))
        .sort((left, right) => left.target - right.target);
      if (!snapshot || kept.length === 0) return { targets: [], change: null };
      return {
        targets: kept.map(({ target }) => target),
        change: {
          action: "set-values",
          gridId: work.gridId,
          columns: snapshot.columns.map(({ id, name }) => ({ id, name })),
          newOptions: [],
          items: kept.map(({ target, row: { row } }) => ({
            rowId: row.rowId,
            seen: row.mark,
            values: Object.fromEntries(written.get(target)!),
          })),
        },
      };
    },
    reasonFor: (target, columnId) => {
      if (columnId !== null && written.get(target)?.has(columnId)) return null;
      const expects = invalid.get(`${target} ${columnId}`);
      if (expects) return { reason: "invalid-value", expects };
      if (![...entries.values()].some((entry) => entry.target === target))
        return { reason: "changed-by-others" };
      const isGone = !columns.some(({ id }) => id === columnId);
      return { reason: isGone ? "column-changed" : "no-content" };
    },
  };
}

export async function textBatch(
  work: Work<"write-text">,
  targets: readonly number[],
  { blocks }: TextSnapshot,
  latest: FindMark,
): Promise<WriteBatch> {
  const entries = new Map<string, { target: number; block: LabeledBlock["block"] }>();
  for (const target of targets) {
    const { blockId, seen } = work.blocks[target]!;
    const now = await latest({ gridId: "", id: blockId, mark: seen });
    const found = blocks.find(({ block }) => block.blockId === now.id && block.mark === now.mark);
    if (found) entries.set(found.label, { target, block: found.block });
  }
  const written = new Map<number, string>();
  return {
    tools: WRITE_TEXT_TOOLS,
    size: entries.size,
    what: `${entries.size} 段文字`,
    lines: [...entries].map(([label, { block }]) => `[${label}] ${block.text.trim()}`),
    accept: (value) => {
      const parsed = parseToolInput("write_text", value);
      if (!parsed.ok) return [parsed.problem];
      return parsed.input.paragraphs.flatMap(({ paragraph, text }) => {
        const entry = entries.get(plainRef(paragraph).toUpperCase());
        if (!entry) return [`${clipText(paragraph, 20)} 不在这一批里，没有收。`];
        if (text.trim()) written.set(entry.target, text);
        return [];
      });
    },
    missing: () =>
      [...entries].flatMap(([label, { target }]) => (written.has(target) ? [] : [label])),
    result: () => {
      const kept = [...entries.values()]
        .filter(({ target }) => written.has(target))
        .sort((left, right) => left.target - right.target);
      if (kept.length === 0) return { targets: [], change: null };
      return {
        targets: kept.map(({ target }) => target),
        change: {
          action: "set-text",
          items: kept.map(({ target, block }) => ({
            blockId: block.blockId,
            seen: block.mark,
            find: null,
            text: written.get(target)!,
          })),
        },
      };
    },
    reasonFor: (target) => {
      if (written.has(target)) return null;
      const isThere = [...entries.values()].some((entry) => entry.target === target);
      return { reason: isThere ? "no-content" : "changed-by-others" };
    },
  };
}
