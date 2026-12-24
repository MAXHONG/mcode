import { ASSISTANT_LIMITS, type EditableKind, type EditAction } from "@mcode/shared";
import type { EditChange, EditValue } from "#src/connectors/editingData.js";
import { readAgain } from "./abort.js";
import { toCellValue, VALUE_FORMATS } from "./cellValues.js";
import { knownText } from "./dangers.js";
import type { DocumentAccess } from "./documentAccess.js";
import type { LabeledBlock, OpenDocument } from "./documentBook.js";
import type { DocumentReading } from "./documentReading.js";
import { listDocuments } from "./documentStore.js";
import {
  draftChange,
  type DraftItem,
  type DraftResult,
  overwritten,
  requireAction,
  roomFor,
} from "./draftItems.js";
import {
  findColumn,
  type GridColumn,
  type GridSnapshot,
  type LabeledRow,
  matchRows,
  rowsInRange,
  targetOf,
  totalRow,
} from "./gridSnapshot.js";
import { plainRef } from "./labels.js";
import { rowsLater, textLater } from "./laterDrafts.js";
import type { ItemEffect, PlannedPlace } from "./planStore.js";
import { clipText, listText, quoteName } from "./resultText.js";
import { skipReasonText } from "./skipReasons.js";
import type { TaskSession } from "./taskSession.js";
import { userWords } from "./threadStore.js";
import { ToolInputError } from "./toolInput.js";
import type { ToolInput } from "./toolSchemas.js";

/** 一次工具调用得到的一项，编号给模型用。写不了的单独记，结果清单里照样列出来。 */
export interface PlanEntry {
  number: number;
  drafts: DraftItem[];
  skipped: PlannedPlace[];
}

const MAX_NAMED = 400;

/** 把模型说的“哪几行、写什么”换成一项项改动。这里只读，不写任何东西；数量、原来的内容都由连接器数。 */
export class ChangePlanner {
  readonly entries: PlanEntry[] = [];
  /** 要改的超过上限，只取了前面的。 */
  limited = false;
  /** 要排序、但平台没有接口的几篇。 */
  readonly cannotSort = new Set<number>();
  private added = 0;

  constructor(
    private readonly session: TaskSession,
    private readonly access: DocumentAccess,
    private readonly reading: DocumentReading,
    /** 这个任务里已经写过或同意了的处数，和要改的文档。 */
    private readonly already: { places: number; documents: ReadonlySet<number> },
  ) {}

  get places(): number {
    return this.entries
      .flatMap(({ drafts }) => drafts)
      .reduce((count, { places }) => count + places.length, 0);
  }

  drop(numbers: readonly number[]): void {
    for (const number of numbers) {
      const index = this.entries.findIndex((entry) => entry.number === number);
      if (index < 0) throw new ToolInputError(`没有第 ${number} 项。`);
      this.entries.splice(index, 1);
    }
  }

  async rows(input: ToolInput<"plan_rows">): Promise<string> {
    const document = await this.target(input.document);
    requireAction(document, "set-values");
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const { set, each, write_later: later } = input;
    if (!set && !each && !later) throw new ToolInputError("set、each、write_later 至少写一样。");
    if ((set || later) && !input.rows)
      throw new ToolInputError("用 set 或 write_later 时，要用 rows 写明是哪些行。");
    const rows = input.rows ? this.rowsOf(document, snapshot, input.rows) : [];
    const results: DraftResult[] = [];
    if (set || each) {
      const values = new Map<LabeledRow, Record<string, EditValue>>();
      const shared = set ? this.valuesOf(document, snapshot, set) : {};
      if (set) for (const row of rows) values.set(row, { ...shared });
      for (const { row: label, set: own } of each ?? []) {
        const row = this.rowOf(document, snapshot, label);
        const known = [...values.keys()].find((other) => other.label === row.label) ?? row;
        values.set(known, { ...values.get(known), ...this.valuesOf(document, snapshot, own) });
      }
      const items = this.within(
        [...values].map(([{ row }, cells]) => ({
          rowId: row.rowId,
          seen: row.mark,
          values: cells,
        })),
        ({ values: cells }) => Object.keys(cells).length,
      );
      results.push(
        await this.draft(document, input.say, snapshot, {
          action: "set-values",
          ...targetOf(snapshot),
          newOptions: [],
          items,
        }),
      );
    }
    if (later) results.push(this.writeLater(document, snapshot, rows, later, input.say));
    return this.add(results);
  }

  async text(input: ToolInput<"plan_text">): Promise<string> {
    const document = await this.target(input.document);
    if (document.kind !== "text")
      throw new ToolInputError(`文档 ${document.number} 是表格，用填写表格的工具。`);
    const { blocks } = await this.reading.text(document);
    const { edits, insert, remove, rewrite_later: later } = input;
    if (!edits && !insert && !remove && !later)
      throw new ToolInputError("edits、insert、remove、rewrite_later 至少写一样。");
    const results: DraftResult[] = [];
    if (edits) {
      requireAction(document, "set-text");
      const items = edits.map(({ paragraph, find, text }) => {
        const { block, label } = this.blockOf(document, paragraph);
        if (!block.editable) throw new ToolInputError(`${label} 平台不让单独改。`);
        if (find !== undefined && block.text.split(find).length !== 2)
          throw new ToolInputError(`find 要在 ${label} 里恰好出现一次，照原文抄，可以多抄几个字。`);
        return { blockId: block.blockId, seen: block.mark, find: find ?? null, text };
      });
      results.push(
        await this.draft(document, input.say, null, {
          action: "set-text",
          items: this.within(items, () => 1),
        }),
      );
    }
    if (insert) {
      requireAction(document, "insert-text");
      const after = /^start$/iu.test(insert.after.trim())
        ? null
        : this.blockOf(document, insert.after).block;
      results.push(
        await this.draft(document, input.say, null, {
          action: "insert-text",
          after: after && { blockId: after.blockId, seen: after.mark },
          items: this.within(insert.paragraphs, () => 1),
        }),
      );
    }
    if (later) {
      requireAction(document, "set-text");
      const chosen = this.within(this.blocksOf(document, blocks, later.paragraphs), () => 1);
      const locked = chosen.find(({ block }) => !block.editable);
      if (locked) throw new ToolInputError(`${locked.label} 平台不让单独改，去掉它。`);
      results.push(
        textLater({
          document,
          text: input.say,
          how: later.how,
          chosen,
          samples: later.samples.map(({ paragraph, text }) => ({
            label: this.blockOf(document, paragraph).label,
            sample: text,
          })),
        }),
      );
    }
    if (remove) {
      requireAction(document, "remove");
      const items = remove.map((label) => {
        const { block } = this.blockOf(document, label);
        return { place: { kind: "block" as const, blockId: block.blockId }, seen: block.mark };
      });
      results.push(
        await this.draft(document, input.say, null, {
          action: "remove",
          items: this.within(items, () => 1),
        }),
      );
    }
    return this.add(results);
  }

  async table(input: ToolInput<"plan_table">): Promise<string> {
    const document = await this.target(input.document);
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const { add_rows: added, remove_rows: removed, sort, view } = input;
    if (!added && !removed && !sort && !view)
      throw new ToolInputError("add_rows、remove_rows、sort、view 至少写一样。");
    const changes: EditChange[] = [];
    if (added) {
      requireAction(document, "add-rows");
      const items = added.map((cells) => ({ values: this.valuesOf(document, snapshot, cells) }));
      const total = document.kind === "sheet" ? totalRow(snapshot) : null;
      const above = total && document.online!.abilities.addRowsAbove ? total.row : null;
      if (total && !above && (sort || this.has(document, snapshot, ["sort"])))
        throw new ToolInputError(SORT_AFTER_TOTAL);
      changes.push({
        action: "add-rows",
        ...targetOf(snapshot),
        newOptions: [],
        above: above && { rowId: above.rowId, seen: above.mark },
        items: this.within(items, () => 1),
      });
    }
    if (view) {
      requireAction(document, "add-view");
      changes.push({
        action: "add-view",
        ...targetOf(snapshot),
        name: view.name,
        conditions: view.conditions.map(({ column, test, values }) => ({
          columnId: findColumn(snapshot.columns, column).id,
          test,
          values: values ?? [],
        })),
      });
    }
    if (sort) {
      if (document.online && !document.online.abilities.actions.includes("sort"))
        this.cannotSort.add(document.number);
      requireAction(document, "sort");
      if (this.has(document, snapshot, ["add-rows"], "below-total"))
        throw new ToolInputError(SORT_AFTER_TOTAL);
      const by = sort.map(({ column, descending }) => ({
        columnId: findColumn(snapshot.columns, column).id,
        descending: descending ?? false,
      }));
      const isEdited = added || this.has(document, snapshot, ["set-values", "add-rows"]);
      changes.push({
        action: "sort",
        ...targetOf(snapshot),
        by,
        ...(isEdited ? { afterEdits: true as const } : {}),
      });
    }
    if (removed) {
      requireAction(document, "remove");
      const items = this.rowsOf(document, snapshot, removed).map(({ row }) => ({
        place: { kind: "row" as const, gridId: snapshot.grid.id, rowId: row.rowId },
        seen: row.mark,
      }));
      changes.push({ action: "remove", items: this.within(items, () => 1) });
    }
    const results: DraftResult[] = [];
    for (const change of changes)
      results.push(await this.draft(document, input.say, snapshot, change));
    return this.add(results);
  }

  /** 这张表前面列过这几种改动没有。 */
  private has(
    document: OpenDocument,
    { grid }: GridSnapshot,
    actions: readonly EditAction[],
    addedAt?: DraftItem["addedAt"],
  ): boolean {
    return this.entries.some(({ drafts }) =>
      drafts.some(
        (draft) =>
          draft.document.number === document.number &&
          draft.gridId === grid.id &&
          actions.includes(draft.action) &&
          (addedAt === undefined || draft.addedAt === addedAt),
      ),
    );
  }

  /** 要改的一篇。一次任务最多改 5 份。 */
  async target(label: string): Promise<OpenDocument> {
    const number = Number(plainRef(label));
    if (!Number.isInteger(number))
      throw new ToolInputError("只能改用户给的文档，用文档编号，例如 1。");
    const document = await this.access.get(number);
    const documents = new Set([
      ...this.already.documents,
      ...this.entries.flatMap(({ drafts }) => drafts.map((draft) => draft.document.number)),
      number,
    ]);
    if (documents.size > ASSISTANT_LIMITS.targets)
      throw new ToolInputError(
        `一次任务最多改 ${ASSISTANT_LIMITS.targets} 份文档，已经到了。告诉用户其余的下次再做。`,
      );
    return document;
  }

  async draft(
    document: OpenDocument,
    text: string,
    snapshot: GridSnapshot | null,
    change: EditChange,
  ): Promise<DraftResult> {
    const { session } = this;
    const { ref, account } = document.online!;
    const { words, restorable } = await session.read((db, task) => {
      const row = listDocuments(db, task.id).find(({ number }) => number === document.number);
      const failed = row?.version_state && row.version_state !== "saved";
      return { words: userWords(db, task.thread_id), restorable: !failed };
    });
    return draftChange(
      { document, change, text, snapshot },
      {
        restorable: restorable && (document.online!.abilities.version?.restorable ?? false),
        known: knownText(session.memory, document, words),
      },
      (part) =>
        readAgain(session.soft, () =>
          session.parts.editing.prepare(account, ref, part, session.soft),
        ),
    );
  }

  /** 登记成一项，告诉模型程序数出来的结果。 */
  add(results: readonly DraftResult[]): string {
    const drafts = results.flatMap((result) => result.drafts);
    const skipped = results.flatMap((result) => result.skipped);
    const unchanged = results.reduce((count, result) => count + result.unchanged, 0);
    const same = unchanged > 0 ? `${unchanged} 处已经是要写的内容，不用写。` : "";
    if (drafts.length === 0) {
      const isStale = skipped.some(
        ({ reason }) => reason === "gone" || reason === "changed-by-others",
      );
      const again = isStale ? "重新读一遍再列。" : "";
      throw new ToolInputError(`这一项没有能写的地方。${same}${skippedText(skipped)}${again}`);
    }
    // 去掉过的编号不再用，免得模型说的“第 2 项”指到新的一项。
    const number = (this.added += 1);
    this.entries.push({ number, drafts, skipped });
    const lines = drafts.map((draft) => {
      const count = draft.places.length;
      const replaced = overwritten(draft.action, draft.places);
      const extra = [
        ...(replaced > 0 ? [`${replaced} 处会换掉原来的内容`] : []),
        ...(draft.hidden > 0 ? [`${draft.hidden} 处在隐藏或被筛掉的行里`] : []),
        ...draft.effects.map((effect) => EFFECT_TEXTS[effect]),
        ...(draft.addedAt === "above-total" ? ["加在合计行上面"] : []),
        ...(draft.dangers.length > 0 ? ["要用户单独打勾"] : []),
      ];
      return `${count} 处${extra.length > 0 ? `（${extra.join("，")}）` : ""}`;
    });
    return [
      `第 ${number} 项已列入：${lines.join("；")}。`,
      ...(same ? [same] : []),
      ...(skipped.length > 0 ? [skippedText(skipped)] : []),
      ...(this.limited
        ? [`一次最多改 ${ASSISTANT_LIMITS.places} 处，只列了前面的，要告诉用户其余的下次再做。`]
        : []),
    ].join("\n");
  }

  blockOf(document: OpenDocument, label: string): LabeledBlock {
    const found = this.session.memory.book.findBlock(document.number, label);
    if (found) return found;
    throw new ToolInputError(`文档 ${document.number} 里没有段落 ${clipText(label, 20)}。`);
  }

  valuesOf(
    document: OpenDocument,
    snapshot: GridSnapshot,
    cells: ReadonlyArray<{ column: string; value: string }>,
  ): Record<string, EditValue> {
    const { book } = this.session.memory;
    const source: { kind: EditableKind; snapshot: GridSnapshot } = {
      kind: document.kind,
      snapshot,
    };
    return Object.fromEntries(
      cells.map(({ column: name, value }) => {
        const column = writable(findColumn(snapshot.columns, name));
        const converted = toCellValue(value, column, {
          ...source,
          findRow: (label) => book.findRow(document.number, snapshot.grid.id, label),
        });
        if ("value" in converted) return [column.id, converted.value];
        throw new ToolInputError(
          `这一列要写${VALUE_FORMATS[converted.expects]}，不能写“${clipText(value, 30)}”：\n${quoteName(column.label)}`,
        );
      }),
    );
  }

  rowOf(document: OpenDocument, snapshot: GridSnapshot, label: string): LabeledRow {
    const found = this.session.memory.book.findRow(document.number, snapshot.grid.id, label);
    if (found) return found;
    if (/^S\d+$/iu.test(plainRef(label)))
      throw new ToolInputError(`没有 ${plainRef(label)} 这个结果，重新用 find_rows 找一次。`);
    throw new ToolInputError(
      `这张表里没有第 ${clipText(label, 20)} 行，或者读过以后那里变了。重新读一遍，用现在的行号。`,
    );
  }

  /** 一段行号里的合计行不算：它们不是记录，成批填会把合计盖掉。 */
  rowsOf(document: OpenDocument, snapshot: GridSnapshot, labels: readonly string[]): LabeledRow[] {
    const { selections } = this.session.memory.book;
    let records: Set<LabeledRow> | null = null;
    const found = labels.flatMap((label) => {
      const selection = selections.get(plainRef(label).toUpperCase());
      if (selection) {
        if (selection.document !== document.number || selection.gridId !== snapshot.grid.id)
          throw new ToolInputError(`${selection.label} 是在另一张表里找出来的。`);
        return selection.rows.map((row) => this.rowOf(document, snapshot, row.label));
      }
      const range = rowsInRange(snapshot.rows, label);
      if (!range) return [this.rowOf(document, snapshot, label)];
      records ??= new Set(matchRows(snapshot, []).rows);
      return range.filter((row) => records!.has(row));
    });
    return [...new Map(found.map((row) => [row.label, row])).values()];
  }

  blocksOf(
    document: OpenDocument,
    blocks: readonly LabeledBlock[],
    labels: readonly string[],
  ): LabeledBlock[] {
    const found = labels.flatMap((label) => {
      const range = /^(P\d+)\s*[-–—~至到]\s*(P?\d+)$/iu.exec(plainRef(label));
      if (!range) return [this.blockOf(document, label)];
      const at = (wanted: string) =>
        blocks.findIndex((block) => block.label === `P${wanted.replace(/^P/iu, "")}`);
      const [first, last] = [at(range[1]!), at(range[2]!)];
      if (first < 0 || last < first)
        throw new ToolInputError(`没有 ${clipText(label, 20)} 这一段。`);
      // 图片、嵌入的内容改不了，成段地说时跳过。
      return blocks.slice(first, last + 1).filter(({ block }) => block.editable);
    });
    return [...new Map(found.map((block) => [block.label, block])).values()];
  }

  private writeLater(
    document: OpenDocument,
    snapshot: GridSnapshot,
    rows: readonly LabeledRow[],
    { columns: names, how, samples }: NonNullable<ToolInput<"plan_rows">["write_later"]>,
    text: string,
  ): DraftResult {
    const columns = names.map((name) => writable(findColumn(snapshot.columns, name)));
    return rowsLater({
      document,
      text,
      how,
      snapshot,
      columns,
      chosen: this.within(rows, () => columns.length),
      samples: samples.map(({ row, set }) => ({
        label: this.rowOf(document, snapshot, row).label,
        sample: this.valuesOf(document, snapshot, set),
      })),
    });
  }

  /** 超过一次能改的处数时，只取前面的。 */
  within<T>(items: readonly T[], size: (item: T) => number): T[] {
    let room = roomFor(this.already.places + this.places);
    const kept: T[] = [];
    for (const item of items) {
      room -= size(item);
      if (room < 0) {
        this.limited = true;
        break;
      }
      kept.push(item);
    }
    if (kept.length === 0 && items.length > 0)
      throw new ToolInputError(
        `一次任务最多改 ${ASSISTANT_LIMITS.places} 处，已经到了。告诉用户其余的下次再做。`,
      );
    return kept;
  }
}

/** 加在合计下面以后，合计夹在数据中间，平台上排不了。出计划时就要说，不能等用户同意了再说做不成。 */
const SORT_AFTER_TOTAL =
  "这张表最后一行是合计，新的行只能接在合计下面，加完以后合计夹在中间，就排不了序了。加行和排序只能列一样：照实告诉用户，另一样请用户自己在网页上做。";

const EFFECT_TEXTS: Readonly<Record<ItemEffect, string>> = {
  "affects-everyone": "其他人打开时看到的也会变",
  "whole-undo": "不能逐处退回，要退只能整篇退回",
  "below-total": "表的最后一行是合计，新的行会接在合计下面",
  "total-skips-rows": "合计不会把新的行算进去，要告诉用户",
  "loses-format": "退回时颜色、边框这些格式回不来",
  "loses-comments": "退回时评论回不来",
  "loses-references": "退回时别处对它的引用回不来",
  "loses-history": "退回时创建人和时间回不来",
};

function writable(column: GridColumn): GridColumn {
  if (column.writable) return column;
  throw new ToolInputError(`这一列是公式、自动编号这类，不能填：\n${quoteName(column.label)}`);
}

function skippedText(skipped: readonly PlannedPlace[]): string {
  if (skipped.length === 0) return "";
  const reasons = [...Map.groupBy(skipped, ({ reason }) => reason)].map(
    ([reason, places]) => `${places.length} 处${skipReasonText(reason!)}`,
  );
  return `写不了的：${listText(reasons, "；", MAX_NAMED)}。`;
}
