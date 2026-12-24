import type { AssistantCommentPlan, AssistantDanger } from "@mcode/shared";
import type { EditChange } from "#src/connectors/editingData.js";
import { toCellValue, VALUE_FORMATS } from "./cellValues.js";
import type { ChangePlanner } from "./changePlanner.js";
import { knownText, mainDanger } from "./dangers.js";
import type { LabeledComment, OpenDocument, TextSnapshot } from "./documentBook.js";
import type { DocumentReading } from "./documentReading.js";
import { type GridSnapshot, targetOf } from "./gridSnapshot.js";
import { type DraftItem, requireAction } from "./draftItems.js";
import { hasNewLink, type KnownText } from "./links.js";
import type { ItemWork, PlannedPlace } from "./planStore.js";
import { listText, quoteName } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { userWords } from "./threadStore.js";
import { ToolInputError } from "./toolInput.js";
import type { ToolInput } from "./toolSchemas.js";

type CommentPart = Extract<ItemWork, { kind: "comments" }>["part"];
type CommentWork = Extract<ItemWork, { kind: "comments" }>["each"][number];
type Skipped = NonNullable<AssistantCommentPlan["skipped"]>;

interface PlannedComment {
  document: number;
  mark: string;
  row: LabeledComment["row"];
  change: string | null;
  reply: string | null;
  resolve: boolean;
  skipped: Skipped | null;
  /** 不处理的原因，AI 写的。 */
  why: string | null;
}

const SKIPPED_TEXTS: Readonly<Record<Skipped, string>> = {
  "place-unclear": "划中的原文在文档里找不到，或不止一处，要请用户说明是哪一处",
  "replies-unread": "回复没有读全，可能有人已经说了不用改，只列出来给用户看",
  "cannot-reply": "平台不让用接口回复，可以把写好的回复给用户自己粘贴",
};

/** 处理评论：一条评论的改正文、回复、标成已解决分在三项里，执行时前一样没写成就不做后面的。 */
export class CommentPlanner {
  /** 按评论的 id。 */
  private readonly planned = new Map<string, PlannedComment>();

  constructor(
    private readonly session: TaskSession,
    private readonly reading: DocumentReading,
    private readonly changes: ChangePlanner,
  ) {}

  /** 出计划时每一条都要有个说法：不处理的，用户要在计划和结果里看到原因。 */
  async plan(input: ToolInput<"plan_comments">, needsAll: boolean): Promise<string> {
    const { entries } = this.changes;
    const [listed, planned] = [[...entries], [...this.planned]];
    try {
      this.drop(input.drop ?? []);
      return await this.list(input, needsAll);
    } catch (error) {
      // 没有列成时，原来的几项照旧。
      entries.splice(0, entries.length, ...listed);
      this.planned.clear();
      for (const [id, plan] of planned) this.planned.set(id, plan);
      throw error;
    }
  }

  private async list(
    input: Omit<ToolInput<"plan_comments">, "drop">,
    needsAll: boolean,
  ): Promise<string> {
    if (!input.each && !input.leave) throw new ToolInputError("each、leave 至少写一样。");
    const document = await this.changes.target(input.document);
    const { book } = this.session.memory;
    const texts = document.kind === "text" ? await this.reading.text(document) : null;
    const known = await this.knownIn(document);
    const works = new Map<CommentPart, Work[]>();
    // 有一条写得不对，整次都不算，改好以后可以原样再列。
    const planned = new Map<string, PlannedComment>();
    const notes: string[] = [];
    const find = (label: string) => {
      const entry = book.findComment(document.number, label);
      if (!entry) throw new ToolInputError(`没有评论 ${label}，先用 read_comments 读。`);
      const { id } = entry.comment;
      if (planned.has(id) || this.isPlanned(id))
        throw new ToolInputError(
          `评论 ${entry.label} 已经列过了。要改的话，写 drop 去掉原来那一项，把里面的评论一起重新列。`,
        );
      return entry;
    };
    const add = (
      part: CommentPart,
      { comment, row }: LabeledComment,
      { change, ...details }: Pick<Work, "change" | "place" | "dangers"> & Partial<Work["at"]>,
    ) => {
      requireAction(document, change.action);
      const { place, dangers, gridId = null, grid = null, columns = [], labels = [] } = details;
      const work = {
        commentId: comment.id,
        mark: comment.mark,
        row: row && { gridId: row.gridId, rowId: row.rowId },
        change,
        place,
        dangers,
        at: { gridId, grid, columns, labels },
      };
      works.set(part, [...(works.get(part) ?? []), work]);
    };
    const noted = ({ comment, row }: LabeledComment) => ({
      document: document.number,
      mark: comment.mark,
      row,
    });
    for (const { comment: label, text, reply, resolve = false } of input.each ?? []) {
      const entry = find(label);
      const { comment } = entry;
      const plan: PlannedComment = {
        ...noted(entry),
        change: text ?? null,
        reply: reply ?? null,
        resolve,
        skipped: null,
        why: null,
      };
      const place = text === undefined ? null : findPlace(entry, texts);
      plan.skipped = problemOf(entry, plan, place !== null);
      planned.set(comment.id, plan);
      if (plan.skipped) {
        notes.push(`${entry.label} 不处理：${SKIPPED_TEXTS[plan.skipped]}。`);
        continue;
      }
      if (text !== undefined) {
        const { change, snapshot } = this.textChange(document, place!, text, entry);
        const [draft] = (await this.changes.draft(document, SAY.text, snapshot, change)).drafts;
        const [shown] = draft?.places ?? [];
        if (!draft || !shown || draft.work.kind !== "change")
          throw new ToolInputError(`${entry.label} 划中的地方不能改，或者已经是这样写的。`);
        add("text", entry, { ...draft, change: draft.work.change, place: shown });
      }
      const spot = { kind: "comment" as const, quote: comment.quote };
      const { id: commentId, mark: seen } = comment;
      if (reply !== undefined)
        add("reply", entry, {
          change: { action: "reply", commentId, seen, text: reply },
          place: { spot, columnId: null, before: null, after: reply },
          dangers: hasNewLink(reply, known) ? ["new-link"] : [],
        });
      if (resolve && !comment.canResolve) {
        plan.resolve = false;
        notes.push(`${entry.label} 平台不让用接口标成已解决，要用户自己点。`);
      } else if (resolve)
        add("resolve", entry, {
          change: { action: "resolve", commentId, seen, resolved: true },
          place: { spot, columnId: null, before: null, after: null },
          dangers: [],
        });
    }
    for (const { comment: label, why } of input.leave ?? []) {
      const entry = find(label);
      const left = { change: null, reply: null, resolve: false, skipped: null, why };
      planned.set(entry.comment.id, { ...noted(entry), ...left });
    }
    const drafts = [...works].flatMap(([part, work]) => toDrafts(document, part, work));
    const added =
      drafts.length > 0 ? [this.changes.add([{ drafts, unchanged: 0, skipped: [] }])] : [];
    for (const [id, plan] of planned) this.planned.set(id, plan);
    const unsaid = (book.comments.get(document.number) ?? []).filter(
      ({ comment }) => !comment.resolved && !this.planned.has(comment.id),
    );
    if (needsAll && unsaid.length > 0)
      notes.push(
        `还有 ${unsaid.length} 条没有解决的没有说怎么处理：${listText(
          unsaid.map(({ label }) => label),
          "、",
          400,
        )}。不处理的写在 leave 里，每条说明原因。`,
      );
    return [...added, ...notes].join("\n") || "记下了。";
  }

  /**
   * 交计划之前，凡是要处理评论的文档都重新读一遍评论。卡片上的原话、回复逐条照读到的列，不靠模型记得重读；
   * 读过以后有人回复过、改过或解决了的，要重新列。
   */
  async refresh(): Promise<void> {
    const { book } = this.session.memory;
    const works = Map.groupBy(this.planned, ([, { document }]) => document);
    for (const [number, planned] of works) {
      const document = book.documents.get(number)!;
      const isByRow = document.online?.abilities.comments?.by === "row";
      const rows = new Map(
        planned.flatMap(([, { row }]) =>
          row ? [[`${row.gridId} ${row.rowId}`, row] as const] : [],
        ),
      );
      const found = await this.reading.comments(document, isByRow ? [...rows.values()] : null);
      const marks = new Map(found.map(({ comment }) => [comment.id, comment.mark]));
      const stale = new Set(
        planned.flatMap(([id, { mark }]) => (marks.get(id) === mark ? [] : [id])),
      );
      if (stale.size > 0) {
        const items = this.changes.entries.filter(({ drafts }) =>
          drafts.some((draft) => commentsOf(draft).some((id) => stale.has(id))),
        );
        this.drop(items.map((item) => item.number));
        for (const id of stale) this.planned.delete(id);
        throw new ToolInputError(
          `文档 ${number} 有 ${stale.size} 条评论读过以后变了：有人回复过、改过、解决了或删掉了。这几条所在的 ${items.length} 项已经去掉，用 read_comments 重新读，再列一次。`,
        );
      }
      // 整篇都重新读了，没有读到的就是删掉了；按记录查评论的表只重新读了要处理的几行。
      if (!isByRow) book.comments.set(number, found);
    }
  }

  /** 已经列进某一项。说过不处理的、程序判断处理不了的，可以改主意再列。 */
  private isPlanned(id: string): boolean {
    const plan = this.planned.get(id);
    return plan !== undefined && plan.skipped === null && plan.why === null;
  }

  /** 逐条列出读到的评论，包括不处理的；没有打算处理评论时为空。 */
  cardComments(): AssistantCommentPlan[] {
    const { comments } = this.session.memory.book;
    const documents = new Set([...this.planned.values()].map(({ document }) => document));
    return [...documents].flatMap((number) =>
      (comments.get(number) ?? []).flatMap(({ comment }): AssistantCommentPlan[] => {
        const plan = this.planned.get(comment.id);
        if (!plan && comment.resolved) return [];
        return [
          {
            id: comment.id,
            document: number,
            text: comment.text,
            author: comment.author,
            quote: comment.quote,
            change: plan?.skipped ? null : (plan?.change ?? null),
            reply:
              plan?.skipped === "cannot-reply" || !plan?.skipped ? (plan?.reply ?? null) : null,
            resolve: !plan?.skipped && (plan?.resolve ?? false),
            skipped: plan?.skipped ?? null,
            why: plan?.why ?? null,
          },
        ];
      }),
    );
  }

  /** 去掉前面列过的几项；里面的评论不再算计划里的，可以重新列。 */
  drop(numbers: readonly number[]): void {
    const dropped = this.changes.entries.filter(({ number }) => numbers.includes(number));
    this.changes.drop(numbers);
    for (const id of dropped.flatMap(({ drafts }) => drafts.flatMap(commentsOf)))
      this.planned.delete(id);
  }

  private textChange(
    document: OpenDocument,
    place: TextPlace,
    text: string,
    entry: LabeledComment,
  ): { change: EditChange; snapshot: GridSnapshot | null } {
    if (place.kind === "block") {
      const item = { blockId: place.blockId, seen: place.seen, find: place.find, text };
      return { change: { action: "set-text", items: [item] }, snapshot: null };
    }
    const snapshot = [...this.session.memory.book.grids.entries()].find(
      ([key]) => key === `${document.number} ${place.gridId}`,
    )?.[1];
    const row = snapshot?.rows.find((candidate) => candidate.row.rowId === place.rowId);
    const column = snapshot?.columns.find(({ id }) => id === place.columnId);
    if (!snapshot || !row || !column)
      throw new ToolInputError(`先用 read_document 读 ${entry.label} 所在的那张表。`);
    const converted = toCellValue(text, column, {
      kind: document.kind,
      snapshot,
      findRow: () => null,
    });
    if ("expects" in converted)
      throw new ToolInputError(
        `${entry.label} 所在的这一列要写${VALUE_FORMATS[converted.expects]}：\n${quoteName(column.label)}`,
      );
    const { rowId, mark: seen } = row.row;
    return {
      change: {
        action: "set-values",
        ...targetOf(snapshot),
        newOptions: [],
        items: [{ rowId, seen, values: { [column.id]: converted.value } }],
      },
      snapshot,
    };
  }

  private async knownIn(document: OpenDocument): Promise<KnownText> {
    const words = await this.session.read((db, task) => userWords(db, task.thread_id));
    return knownText(this.session.memory, document, words);
  }
}

/** 一条评论要做的三样里的一样。 */
interface Work extends CommentWork {
  place: Omit<PlannedPlace, "target">;
  dangers: readonly AssistantDanger[];
  /** 改的是哪张表的哪一列；不是表格的为空。 */
  at: Pick<DraftItem, "gridId" | "grid" | "columns" | "labels">;
}

const SAY: Readonly<Record<CommentPart, string>> = {
  text: "按评论改划中的内容",
  reply: "回复评论",
  resolve: "把处理好的评论标成已解决",
};

const commentsOf = ({ work }: DraftItem): string[] =>
  work.kind === "comments" ? work.each.map(({ commentId }) => commentId) : [];

/** 要单独打勾的、改的列不一样的，分开成项。 */
function toDrafts(document: OpenDocument, part: CommentPart, works: readonly Work[]): DraftItem[] {
  const keyOf = ({ dangers, at }: Work) =>
    JSON.stringify([mainDanger(dangers), at.gridId, at.columns]);
  return [...Map.groupBy(works, keyOf).values()].map((group) => ({
    document,
    action: group[0]!.change.action,
    text: SAY[part],
    ...group[0]!.at,
    addedAt: null,
    work: {
      kind: "comments",
      part,
      each: group.map(({ commentId, mark, row, change }) => ({ commentId, mark, row, change })),
    },
    places: group.map(({ place }, target) => ({ ...place, target })),
    dangers: [...new Set(group.flatMap(({ dangers }) => dangers))],
    hidden: 0,
    effects: [],
    requests: group.length,
  }));
}

/** 回复没读全的整条不处理；要改正文又找不准的，也不回复。 */
function problemOf(
  { comment }: LabeledComment,
  { change, reply }: PlannedComment,
  isPlaced: boolean,
): Skipped | null {
  if (!comment.repliesComplete) return "replies-unread";
  if (change !== null && !isPlaced) return "place-unclear";
  return reply !== null && !comment.canReply ? "cannot-reply" : null;
}

type TextPlace =
  | { kind: "block"; blockId: string; seen: string; find: string | null }
  | { kind: "cell"; gridId: string; rowId: string; columnId: string };

/** 平台给了位置就用它；只给了划中的原文时，在全文里恰好出现一次才算找到，不猜。 */
function findPlace(
  { comment: { place, quote } }: LabeledComment,
  texts: TextSnapshot | null,
): TextPlace | null {
  if (place?.kind === "cell") return place;
  const blocks = (texts?.blocks ?? []).map(({ block }) => block).filter((block) => block.editable);
  if (place?.kind === "block") {
    const block = blocks.find(({ blockId }) => blockId === place.blockId);
    if (!block) return null;
    const { blockId, mark: seen } = block;
    if (!quote) return { kind: "block", blockId, seen, find: null };
    return block.text.split(quote).length === 2
      ? { kind: "block", blockId, seen, find: quote }
      : null;
  }
  // 没有读全时，看着只有一处的可能还有别处。
  if (!quote || !texts?.complete) return null;
  const hits = blocks.filter(({ text }) => text.includes(quote));
  const [block] = hits;
  if (!block || hits.length > 1 || block.text.split(quote).length !== 2) return null;
  return { kind: "block", blockId: block.blockId, seen: block.mark, find: quote };
}
