import { randomUUID } from "node:crypto";
import { ASSISTANT_LIMITS, type AssistantRows } from "@mcode/shared";
import type { TextBlock } from "#src/connectors/editingData.js";
import { quoteData } from "#src/private-model/index.js";
import type { ChangePlanner } from "./changePlanner.js";
import type { DocumentAccess } from "./documentAccess.js";
import type { LabeledBlock, LabeledComment, OpenDocument } from "./documentBook.js";
import { blockKey, type DocumentReading, readable, rowKey } from "./documentReading.js";
import {
  findColumn,
  type GridColumn,
  type GridCondition,
  type GridSnapshot,
  isWholeCount,
  type LabeledRow,
  matchRows,
} from "./gridSnapshot.js";
import {
  aroundRows,
  columnText,
  countText,
  gapNotes,
  headLine,
  MAX_CELL_CHARS,
  rowLines,
} from "./gridText.js";
import { findGuide, guidesFor } from "./guides/index.js";
import { plainRef } from "./labels.js";
import type { LibrarySources } from "./librarySources.js";
import { WHOLE_PART } from "./readingRecord.js";
import { clipText, listText, oneLine, takeLines } from "./resultText.js";
import { isComputed, totalsText } from "./tableTotals.js";
import type { TaskSession } from "./taskSession.js";
import { ToolInputError } from "./toolInput.js";
import type { ToolInput } from "./toolSchemas.js";

/** 要读评论，还没有授权：先出授权卡片，不当成出错。 */
export class CommentGrantNeeded extends Error {
  constructor(readonly document: OpenDocument) {
    super("document assistant needs comment grant");
  }
}

/** 两个阶段共用的只读工具。文档里的文字一律放在资料标记里给模型。 */
export class ReadingTools {
  /** 要附在回答里的筛选结果和“怎么点”。 */
  readonly attached: { rowsId: string | null; guides: Set<string> } = {
    rowsId: null,
    guides: new Set(),
  };

  constructor(
    private readonly session: TaskSession,
    private readonly access: DocumentAccess,
    private readonly reading: DocumentReading,
    private readonly library: LibrarySources,
    /** 执行时只能读计划里的文档；出计划时为 null，都能读。 */
    private readonly allowed: ReadonlySet<number> | null,
  ) {}

  async readDocument(input: ToolInput<"read_document">, maxChars: number): Promise<string> {
    const document = await this.open(input.document);
    const from = input.from ? plainRef(input.from) : null;
    if (!document.online) {
      const text = await this.library.read(document, input.from ?? null, maxChars);
      return `${numberText(document)}\n${quoteData(`${nameLine(document)}\n${text}`)}`;
    }
    await this.noteReading(document);
    if (document.kind === "text") return this.readText(document, from, maxChars);
    if (!input.sheet) {
      const grids = await this.reading.grids(document);
      if (grids.length > 1) {
        const lines = grids.map(
          ({ name, rowCount, columns, unsupported }) =>
            `“${clipText(oneLine(name), 60)}”${rowCount === null ? "" : `（约 ${rowCount} 行）`}：${unsupported ? "不是普通的表格，接口读不了" : columns.map((column) => column.name).join("、")}`,
        );
        return `${numberText(document)}，有 ${grids.length} 张表，用 sheet 写明要看哪一张：\n${quoteData(`${nameLine(document)}\n${listText(lines, "\n", maxChars)}`)}`;
      }
    }
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const start = from === null ? 0 : snapshot.rows.findIndex(({ label }) => label === from);
    if (start < 0) throw new ToolInputError(`没有第 ${clipText(from!, 20)} 行。`);
    const above = this.showAround(document, snapshot, maxChars);
    const shown = takeLines(rowLines(snapshot.rows, snapshot.columns), start, maxChars * 0.8);
    this.giveRows(document, snapshot, snapshot.rows, start, shown);
    return [
      `${numberText(document)}，这张表${countText(snapshot)}`,
      ...gapNotes([snapshot]),
      quoteData(
        [
          nameLine(document),
          `表名：${clipText(oneLine(snapshot.grid.name), 60)}`,
          ...above,
          `列：${snapshot.columns.map(columnText).join("；")}`,
          headLine(document, snapshot.columns),
          shown.text,
        ].join("\n"),
      ),
      nextText(snapshot.rows, shown.next),
      ...this.adviceFor(shown.next),
    ].join("\n");
  }

  async findRows(input: ToolInput<"find_rows">, maxChars: number): Promise<string> {
    const document = await this.open(input.document);
    const conditions: GridCondition[] = (input.conditions ?? []).map((condition) => ({
      ...condition,
      values: condition.values ?? [],
    }));
    const totals = { sum: input.sum ?? [], groupBy: input.group_by ?? null };
    if (!document.online) {
      const sheet = input.sheet ?? null;
      const text = await this.library.rows(document, { sheet, conditions, totals }, maxChars);
      return `${numberText(document)}\n${quoteData(`${nameLine(document)}\n${text}`)}`;
    }
    await this.noteReading(document);
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const matches = matchRows(snapshot, conditions, totals);
    const columns = input.columns?.length
      ? input.columns.map((name) => findColumn(snapshot.columns, name))
      : snapshot.columns;
    const selection = this.session.memory.book.addSelection({
      document: document.number,
      gridId: snapshot.grid.id,
      rows: matches.rows,
    });
    const hidden = matches.rows.filter(({ row }) => row.hidden).length;
    if (input.show) this.show(document, snapshot, matches, columns, hidden);
    const from = input.from ? plainRef(input.from) : null;
    const start = from === null ? 0 : matches.rows.findIndex(({ label }) => label === from);
    if (start < 0) throw new ToolInputError(`这次的结果里没有第 ${clipText(from!, 20)} 行。`);
    const shown = takeLines(rowLines(matches.rows, columns), start, maxChars * 0.8);
    if (snapshot.columns.every((column) => columns.includes(column)))
      this.giveRows(document, snapshot, matches.rows, start, shown);
    if (isComputed(conditions, totals))
      this.session.memory.record.give({
        document: document.number,
        part: snapshot.grid.id,
        keys: snapshot.rows.map(({ row }) => rowKey(row)),
        counted: true,
      });
    const above = this.showAround(document, snapshot, maxChars);
    const computed = totalsText(matches);
    const { unrecognized, blank } = matches;
    return [
      `[${selection.label}] 在 ${matches.scanned} 行里找到 ${matches.rows.length} 行。`,
      ...(snapshot.complete ? [] : ["这张表没有读全，不能当作总数，回答时要说明。"]),
      ...gapNotes([snapshot]),
      ...(unrecognized > 0
        ? [`另有 ${unrecognized} 行的日期或数字认不出来（例如“待定”），没有算进去，要告诉用户。`]
        : []),
      ...(blank > 0 ? [`另有 ${blank} 行没有填这一列，没有算进去，要告诉用户。`] : []),
      ...(hidden > 0 ? [`其中 ${hidden} 行现在被隐藏或筛掉了，用户在网页上看不到。`] : []),
      ...(input.show ? ["结果已经做成表格显示给用户，不用再抄一遍。"] : []),
      ...(computed ? [`程序在这 ${matches.rows.length} 行上算的：\n${quoteData(computed)}`] : []),
      ...(matches.rows.length > 0
        ? [
            quoteData([...above, headLine(document, columns), shown.text].join("\n")),
            nextText(matches.rows, shown.next),
          ]
        : above.length > 0
          ? [quoteData(above.join("\n"))]
          : []),
    ].join("\n");
  }

  async readComments(
    input: ToolInput<"read_comments">,
    planner: ChangePlanner,
    maxChars: number,
  ): Promise<string> {
    const document = await this.open(input.document);
    const online = readable(document);
    const { comments } = online.abilities;
    if (!comments) throw new ToolInputError("接口读不了这种文档的评论，请用户自己看。");
    if (comments.needsGrant) await this.requireCommentGrant(document);
    await this.noteReading(document);
    let found: LabeledComment[];
    if (comments.by === "row") {
      if (!input.rows)
        throw new ToolInputError(
          "这张表只能一行一行查评论，用 rows 写明是哪些行；不知道是哪些行就问用户。",
        );
      const snapshot = await this.reading.grid(document, input.sheet ?? null);
      const rows = planner.rowsOf(document, snapshot, input.rows);
      if (rows.length > ASSISTANT_LIMITS.commentRows)
        throw new ToolInputError(
          `一次最多查 ${ASSISTANT_LIMITS.commentRows} 行的评论，先用 find_rows 缩小范围。`,
        );
      const gridId = snapshot.grid.id;
      found = await this.reading.comments(
        document,
        rows.map(({ label, row }) => ({ gridId, rowId: row.rowId, label })),
      );
    } else found = await this.reading.comments(document, null);
    if (found.length === 0) return "没有评论。";
    const open = found.filter(({ comment }) => !comment.resolved);
    const lines = found.map((entry) => this.commentText(entry));
    return `共 ${found.length} 条评论，${open.length} 条还没有解决。\n${quoteData(listText(lines, "\n", maxChars * 0.9))}`;
  }

  async searchLibrary(input: ToolInput<"search_library">, maxChars: number): Promise<string> {
    return quoteData(await this.library.search(input.words, Math.floor(maxChars * 0.8)));
  }

  /** 和这次用到的文档有关的“怎么点”的编号。 */
  knownGuides(): Set<string> {
    const documents = [...this.session.memory.book.documents.values()];
    const guides = guidesFor(
      documents.map(({ online, kind }) => ({
        connector: online?.account.connector ?? null,
        kind,
      })),
    );
    return new Set(guides.map(({ id }) => id));
  }

  showGuide(input: ToolInput<"show_guide">): string {
    const id = input.guide.trim();
    if (!this.knownGuides().has(id))
      throw new ToolInputError(`没有“${clipText(id, 40)}”这一条，只能用给出的编号。`);
    const guide = findGuide(id, Date.now())!;
    if (input.show) this.attached.guides.add(id);
    const steps = guide.steps.map((step, index) => `${index + 1}. ${step["zh-CN"]}`);
    return `${guide.title["zh-CN"]}\n${steps.join("\n") || "步骤太久没有核对，只给用户官方说明的链接。"}\n${input.show ? "会连同官方说明一起显示给用户，回答里不用再抄一遍。" : "现在只有你看到。是用户要的就写 show: true 再调用一次；不是就不要提。"}`;
  }

  async open(label: string): Promise<OpenDocument> {
    const wanted = plainRef(label).toUpperCase();
    const libraryId = this.session.memory.book.found.get(wanted);
    if (libraryId && !this.allowed) {
      const document = await this.session.parts.catalog.getDocument(libraryId);
      if (!document) throw new ToolInputError("资料库里没有这份资料了。");
      return this.access.openSource(document);
    }
    const number = Number(wanted);
    if (!Number.isInteger(number) || number < 1)
      throw new ToolInputError("没有这份文档。用文档编号，例如 1。");
    if (this.allowed && !this.allowed.has(number))
      throw new ToolInputError(`计划里没有文档 ${number}，开始以后不能再读别的。`);
    return this.access.get(number);
  }

  private async readText(
    document: OpenDocument,
    from: string | null,
    maxChars: number,
  ): Promise<string> {
    const { blocks, complete } = await this.reading.text(document);
    const start = from === null ? 0 : blocks.findIndex(({ label }) => label === from.toUpperCase());
    if (start < 0) throw new ToolInputError(`没有段落 ${clipText(from!, 20)}。`);
    const shown = takeLines(blocks.map(blockLine), start, maxChars * 0.85);
    this.session.memory.record.give({
      document: document.number,
      part: WHOLE_PART,
      keys: blocks
        .slice(start + Number(shown.isCut), shown.next ?? blocks.length)
        .map(({ block }) => blockKey(block)),
      counted: false,
    });
    return [
      `${numberText(document)}，${blocks.length} 段${complete ? "" : "（没有读全）"}`,
      quoteData(`${nameLine(document)}\n${shown.text}`),
      nextText(blocks, shown.next),
      ...this.adviceFor(shown.next),
    ].join("\n");
  }

  /** 一页一页翻长文档，前面读过的会被挤出去，回答时就看不到了。开始改以后没有 read_whole。 */
  private adviceFor(next: number | null): string[] {
    if (next === null || this.allowed) return [];
    return ["要回答整份的问题，不要一页一页翻，改用 read_whole。"];
  }

  /** 表头上面的标题、单位等，每次都给：只看数据行会把万元当成元。放不下的不算看过。 */
  private showAround(document: OpenDocument, snapshot: GridSnapshot, maxChars: number): string[] {
    const around = aroundRows(snapshot);
    if (around.length === 0) return [];
    const lines = around.map(({ text }) => text);
    const { text, next, isCut } = takeLines(lines, 0, maxChars * 0.1);
    this.session.memory.record.give({
      document: document.number,
      part: snapshot.grid.id,
      keys: around.slice(Number(isCut), next ?? around.length).map(({ key }) => key),
      counted: false,
    });
    return [text];
  }

  /** 记下给 AI 看了哪几行。有一格太长、截短了的不算看过。 */
  private giveRows(
    document: OpenDocument,
    { grid, columns }: GridSnapshot,
    rows: readonly LabeledRow[],
    start: number,
    { next, isCut }: Pick<ReturnType<typeof takeLines>, "next" | "isCut">,
  ): void {
    const isWhole = ({ row }: LabeledRow) =>
      columns.every(({ id }) => oneLine(row.cells[id]?.shown ?? "").length <= MAX_CELL_CHARS);
    const given = rows.slice(start + Number(isCut), next ?? rows.length).filter(isWhole);
    this.session.memory.record.give({
      document: document.number,
      part: grid.id,
      keys: given.map(({ row }) => rowKey(row)),
      counted: false,
    });
  }

  private show(
    document: OpenDocument,
    snapshot: GridSnapshot,
    matches: ReturnType<typeof matchRows>,
    columns: readonly GridColumn[],
    hidden: number,
  ): void {
    const rows: AssistantRows = {
      id: randomUUID(),
      taskId: this.session.taskId,
      document: document.number,
      grid: snapshot.grid.name,
      conditions: matches.conditions,
      columns: columns.map(({ label }) => label),
      rows: matches.rows.slice(0, ASSISTANT_LIMITS.shownRows).map(({ row }) => ({
        row: row.row,
        cells: columns.map(({ id }) => row.cells[id]?.shown ?? ""),
        hidden: row.hidden ?? false,
      })),
      matched: matches.rows.length,
      unrecognized: matches.unrecognized,
      blank: matches.blank,
      hidden,
      scanned: matches.scanned,
      complete: isWholeCount(snapshot),
    };
    this.session.parts.shownRows.put(rows);
    this.attached.rowsId = rows.id;
  }

  private async requireCommentGrant(document: OpenDocument): Promise<void> {
    const { account } = document.online!;
    const accounts = await this.session.parts.editing.accounts();
    const found = accounts.find(
      ({ connector, accountId }) =>
        connector === account.connector && accountId === account.accountId,
    );
    if (found?.comments.state === "granted") return;
    const declined = await this.session.read((_db, task) => task.comments_declined === 1);
    if (declined || this.allowed)
      throw new ToolInputError("用户没有授权看评论。评论不处理，其他的照常做，并告诉用户。");
    throw new CommentGrantNeeded(document);
  }

  private commentText({ label, comment, row }: LabeledComment): string {
    const { book } = this.session.memory;
    const notes = [
      ...(comment.resolved ? ["已解决"] : []),
      ...(comment.repliesComplete ? [] : ["回复没有读全，不能代为处理"]),
      ...(comment.canReply ? [] : ["不能用接口回复"]),
    ];
    return [
      `[${label}] ${book.personLabel(comment)}：${oneLine(comment.text)}`,
      ...(row ? [`  在第 ${row.label} 行`] : []),
      ...(comment.quote ? [`  划中的原文：“${oneLine(comment.quote)}”`] : ["  没有划中原文"]),
      ...comment.replies.map((reply) => `  ${book.personLabel(reply)}回复：${oneLine(reply.text)}`),
      ...(notes.length > 0 ? [`  （${notes.join("；")}）`] : []),
    ].join("\n");
  }

  private noteReading(document: OpenDocument): Promise<void> {
    return this.session.noteReading(document.number);
  }
}

const KIND_NAMES = { text: "文字文档", sheet: "在线表格", table: "记录表" } as const;

export const nameLine = ({ title }: OpenDocument) => `标题：${clipText(oneLine(title), 100)}`;

/** 标题是别人起的，只写在资料标记里面。 */
export const numberText = ({ number, kind }: OpenDocument) => `文档 ${number}，${KIND_NAMES[kind]}`;

/** 只在资料标记里面用。 */
export const titleText = ({ number, title, kind }: OpenDocument) =>
  `文档 ${number}《${clipText(oneLine(title), 100)}》，${KIND_NAMES[kind]}`;

const nextText = (entries: ReadonlyArray<{ label: string }>, next: number | null) =>
  next === null ? "（到末尾了）" : `（后面还有，接着看：from 写 ${entries[next]!.label}）`;

/** 一段正文，前面写编号。 */
export const blockLine = ({ label, block }: LabeledBlock) => `[${label}] ${blockText(block)}`;

/** 照原文给，模型要按原文指出换哪几个字；换行后面缩进，正文里写的假编号不会顶到行首。 */
function blockText({ kind, text, spot, editable }: TextBlock): string {
  const line = text.trim().replace(/\r?\n/gu, "\n  ");
  const note = editable ? "" : "（不能改）";
  if (kind === "heading") return `# ${line}${note}`;
  if (kind === "list") return `- ${line}${note}`;
  if (kind === "cell" && spot.kind === "table-cell")
    return `（表格 ${spot.table} 第 ${spot.row} 行 ${spot.column ?? ""}）${line}${note}`;
  return `${line}${note}`;
}
