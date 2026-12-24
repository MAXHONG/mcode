import { randomUUID } from "node:crypto";
import { ASSISTANT_LIMITS, type AssistantRows, type EditColumnType } from "@mcode/shared";
import type { TextBlock } from "#src/connectors/editingData.js";
import { quoteData } from "#src/private-model/index.js";
import type { ChangePlanner } from "./changePlanner.js";
import type { DocumentAccess } from "./documentAccess.js";
import type { LabeledComment, OpenDocument } from "./documentBook.js";
import { type DocumentReading, readable } from "./documentReading.js";
import {
  findColumn,
  type GridColumn,
  type GridCondition,
  type GridSnapshot,
  type LabeledRow,
  matchRows,
} from "./gridSnapshot.js";
import { findGuide, guidesFor } from "./guides/index.js";
import { plainRef } from "./labels.js";
import type { LibrarySources } from "./librarySources.js";
import { clipText, listText, oneLine, takeLines } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { ToolInputError } from "./toolInput.js";
import type { ToolInput } from "./toolSchemas.js";

const MAX_CELL_CHARS = 600;
const MAX_LIST_CHARS = 1_500;

const COLUMN_TYPES: Readonly<Record<EditColumnType, string>> = {
  text: "文字",
  number: "数字",
  date: "日期",
  flag: "勾选",
  option: "单选",
  options: "多选",
  people: "人员",
  link: "网址",
  other: "",
};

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
          ({ name, rowCount, columns }) =>
            `“${clipText(oneLine(name), 60)}”${rowCount === null ? "" : `（约 ${rowCount} 行）`}：${columns.map((column) => column.name).join("、")}`,
        );
        return `${numberText(document)}，有 ${grids.length} 张表，用 sheet 写明要看哪一张：\n${quoteData(`${nameLine(document)}\n${listText(lines, "\n", maxChars)}`)}`;
      }
    }
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const start = from === null ? 0 : snapshot.rows.findIndex(({ label }) => label === from);
    if (start < 0) throw new ToolInputError(`没有第 ${clipText(from!, 20)} 行。`);
    const shown = takeLines(rowLines(snapshot.rows, snapshot.columns), start, maxChars * 0.8);
    return [
      `${numberText(document)}，这张表${countText(snapshot)}`,
      quoteData(
        [
          nameLine(document),
          `表名：${clipText(oneLine(snapshot.grid.name), 60)}`,
          `列：${snapshot.columns.map(columnText).join("；")}`,
          headLine(document, snapshot.columns),
          shown.text,
        ].join("\n"),
      ),
      nextText(snapshot.rows, shown.next),
    ].join("\n");
  }

  async findRows(input: ToolInput<"find_rows">, maxChars: number): Promise<string> {
    const document = await this.open(input.document);
    const conditions: GridCondition[] = (input.conditions ?? []).map((condition) => ({
      ...condition,
      values: condition.values ?? [],
    }));
    if (!document.online) {
      const sheet = input.sheet ?? null;
      const text = await this.library.rows(document, { sheet, conditions }, maxChars);
      return `${numberText(document)}\n${quoteData(`${nameLine(document)}\n${text}`)}`;
    }
    await this.noteReading(document);
    const snapshot = await this.reading.grid(document, input.sheet ?? null);
    const matches = matchRows(snapshot, conditions);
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
    const { unrecognized, blank } = matches;
    return [
      `[${selection.label}] 在 ${matches.scanned} 行里找到 ${matches.rows.length} 行。`,
      ...(snapshot.complete ? [] : ["这张表没有读全，不能当作总数，回答时要说明。"]),
      ...(unrecognized > 0
        ? [`另有 ${unrecognized} 行的日期或数字认不出来（例如“待定”），没有算进去，要告诉用户。`]
        : []),
      ...(blank > 0 ? [`另有 ${blank} 行没有填这一列，没有算进去，要告诉用户。`] : []),
      ...(hidden > 0 ? [`其中 ${hidden} 行现在被隐藏或筛掉了，用户在网页上看不到。`] : []),
      ...(input.show ? ["结果已经做成表格显示给用户，不用再抄一遍。"] : []),
      ...(matches.rows.length > 0
        ? [
            quoteData(`${headLine(document, columns)}\n${shown.text}`),
            nextText(matches.rows, shown.next),
          ]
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

  private async open(label: string): Promise<OpenDocument> {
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
    const lines = blocks.map(({ label, block }) => `[${label}] ${blockText(block)}`);
    const shown = takeLines(lines, start, maxChars * 0.85);
    return [
      `${numberText(document)}，${blocks.length} 段${complete ? "" : "（没有读全）"}`,
      quoteData(`${nameLine(document)}\n${shown.text}`),
      nextText(blocks, shown.next),
    ].join("\n");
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
      complete: snapshot.complete,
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

const nameLine = ({ title }: OpenDocument) => `标题：${clipText(oneLine(title), 100)}`;

/** 标题是别人起的，只写在资料标记里面。 */
const numberText = ({ number, kind }: OpenDocument) => `文档 ${number}，${KIND_NAMES[kind]}`;

/** 只在资料标记里面用。 */
export const titleText = ({ number, title, kind }: OpenDocument) =>
  `文档 ${number}《${clipText(oneLine(title), 100)}》，${KIND_NAMES[kind]}`;

function countText(snapshot: GridSnapshot): string {
  const { rows, complete } = snapshot;
  if (!complete) return `只读到前 ${rows.length} 行，没有读全，不能当作总数`;
  const { scanned } = matchRows(snapshot, []);
  const others = rows.length - scanned;
  return `共 ${scanned} 行${others > 0 ? `，另有 ${others} 行是合计或小计` : ""}`;
}

const nextText = (entries: ReadonlyArray<{ label: string }>, next: number | null) =>
  next === null ? "（到末尾了）" : `（后面还有，接着看：from 写 ${entries[next]!.label}）`;

/** 记录表没有行号，用户说不上“第 12 行”是哪一行。 */
export const headLine = ({ kind }: Pick<OpenDocument, "kind">, columns: readonly GridColumn[]) =>
  `${kind === "table" ? "[编号，用户看不到]" : "[行号]"} ${columns.map(({ label }) => label).join(" | ")}`;

export function rowLines(rows: readonly LabeledRow[], columns: readonly GridColumn[]): string[] {
  return rows.map(({ label, row }) => {
    const cells = columns.map(({ id }) => {
      const cell = row.cells[id];
      return clipText(oneLine(cell?.shown ?? ""), MAX_CELL_CHARS);
    });
    return `[${label}]${row.hidden ? "（隐藏）" : ""} ${cells.join(" | ")}`;
  });
}

export function columnText({ label, type, writable, options }: GridColumn): string {
  const kind = COLUMN_TYPES[type];
  const choices = options?.length ? `：${listText(options, "、", MAX_LIST_CHARS)}` : "";
  const notes = [
    ...(kind || choices ? [`${kind}${choices}`] : []),
    ...(writable ? [] : ["不能填"]),
  ];
  return notes.length > 0 ? `${label}（${notes.join("，")}）` : label;
}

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
