import type { ChangeWriter } from "./changeWriter.js";
import type { AssistantDb } from "./database.js";
import type { OpenDocument } from "./documentBook.js";
import type { DocumentReading } from "./documentReading.js";
import { latestMark } from "./documentStore.js";
import { holdPlaces } from "./heldPlaces.js";
import { type ChangeRow, findChange, listItemChanges, updateChange } from "./ledgerStore.js";
import { pendingComment } from "./pendingChanges.js";
import {
  dangersOf,
  findItem,
  type ItemRow,
  type ItemWork,
  listItems,
  workOf,
} from "./planStore.js";
import { commentMark } from "./stepBooking.js";
import type { TaskSession } from "./taskSession.js";
import { toWriteFailure } from "./taskStop.js";
import { hasNewWords } from "./threadStore.js";

type CommentWork = Extract<ItemWork, { kind: "comments" }>;

/** 一条评论要做的一样。 */
interface Part {
  item: ItemRow;
  row: ChangeRow;
  part: CommentWork["part"];
  mark: string;
  place: CommentWork["each"][number]["row"];
}

const ORDER: readonly CommentWork["part"][] = ["text", "reply", "resolve"];

/** 按评论一条一条做：改正文、回复、标成已解决，前一样没有写成，后面的不做。 */
export class CommentWriter {
  constructor(
    private readonly session: TaskSession,
    private readonly reading: DocumentReading,
    private readonly writer: ChangeWriter,
  ) {}

  async write(document: OpenDocument): Promise<void> {
    const { session } = this;
    const threads = await session.read((db, task) => threadsOf(db, task.id, document.number, true));
    const now = await this.marksNow(document, threads);
    for (const [commentId, parts] of threads) {
      await session.checkpoint();
      const mark = now.get(commentId);
      const isSame = await session.read((db, task) => {
        const seen = commentMark(commentId, parts[0]!.mark);
        return mark === latestMark(db, task.id, document.number, seen).mark;
      });
      if (!isSame) {
        // 出计划以后有人回复过、改过或解决了：整条不做。
        const reason = mark === undefined ? "gone" : "changed-by-others";
        await this.skip(parts, reason);
        continue;
      }
      if (!(await this.answer(document, parts))) return;
    }
  }

  /** 做的过程中新来的、还没有解决的评论有几条；没有处理评论时为 0。 */
  async countNew(document: OpenDocument, known: ReadonlySet<string>): Promise<number> {
    const threads = await this.session.read((db, task) =>
      threadsOf(db, task.id, document.number, false),
    );
    if (threads.size === 0) return 0;
    const found = await this.reading.fetchComments(document, rowsOf(document, threads));
    return found.filter(({ comment }) => !comment.resolved && !known.has(comment.id)).length;
  }

  private async marksNow(
    document: OpenDocument,
    threads: ReadonlyMap<string, Part[]>,
  ): Promise<Map<string, string>> {
    try {
      const found = await this.reading.fetchComments(document, rowsOf(document, threads));
      return new Map(found.map(({ comment }) => [comment.id, comment.mark]));
    } catch (error) {
      throw toWriteFailure(error, document.title);
    }
  }

  /** 返回 false 是用户又说了话，先停在这里。 */
  private async answer(document: OpenDocument, parts: readonly Part[]): Promise<boolean> {
    const { session } = this;
    for (const [index, { item, row }] of parts.entries()) {
      const isBlocked = await session.save((db) => blockedBy(db, parts.slice(0, index), item, row));
      if (isBlocked) continue;
      for (;;) {
        const pending = await session.read((db) => {
          const now = findChange(db, row.id);
          // 写成了、跳过了，或者挪出去等用户决定了。
          return now?.state === "ready" && now.item_id === item.id
            ? pendingComment(db, item, now)
            : null;
        });
        if (!pending) break;
        if (await session.read((db) => hasNewWords(db, session.taskId))) return false;
        await this.writer.write(document, pending);
      }
    }
    return true;
  }

  private skip(parts: readonly Part[], reason: "gone" | "changed-by-others"): Promise<void> {
    return this.session.save((db) => {
      const at = Date.now();
      for (const { row } of parts)
        if (findChange(db, row.id)?.state === "ready")
          updateChange(db, row.id, { state: "skipped", reason, at });
    });
  }
}

/** 前面几样有没有做成。没有做成就不做这一样；前面的要等用户决定时，这一样跟着一起问。 */
function blockedBy(
  db: AssistantDb,
  earlier: readonly Part[],
  item: ItemRow,
  { id }: ChangeRow,
): boolean {
  const row = findChange(db, id);
  if (row?.state !== "ready") return true;
  for (const part of earlier) {
    const before = findChange(db, part.row.id);
    const isDone = before?.state === "applied" || before?.reason === "unchanged";
    if (isDone) continue;
    const holder = before?.item_id ? findItem(db, before.item_id) : null;
    const pending = pendingComment(db, item, row);
    if (before?.state === "ready" && holder?.state === "proposed" && pending) {
      const dangers = dangersOf(holder);
      const held = { place: pending.places[0]!, dangers, before: null, after: null };
      holdPlaces(db, pending, [held], () => []);
    } else updateChange(db, id, { state: "skipped", reason: "depends-on-failed", at: Date.now() });
    return true;
  }
  return false;
}

/** 按评论合起来，每条里按先后排好。onlyReady 时只要还有没做的评论。 */
function threadsOf(
  db: AssistantDb,
  taskId: string,
  document: number,
  onlyReady: boolean,
): Map<string, Part[]> {
  const threads = new Map<string, Part[]>();
  for (const item of listItems(db, taskId)) {
    // 没有打勾的也要算进来：回复没有同意，这条评论就不能悄悄标成已解决。
    if (item.state !== "approved" && item.state !== "declined") continue;
    const work = item.document === document ? workOf(item) : null;
    if (work?.kind !== "comments") continue;
    for (const row of listItemChanges(db, item.id)) {
      const each = work.each[row.target];
      if (!each) continue;
      const parts = threads.get(each.commentId) ?? [];
      parts.push({ item, row, part: work.part, mark: each.mark, place: each.row });
      threads.set(each.commentId, parts);
    }
  }
  for (const [commentId, parts] of threads) {
    parts.sort((left, right) => ORDER.indexOf(left.part) - ORDER.indexOf(right.part));
    if (onlyReady && !parts.some(({ row }) => row.state === "ready")) threads.delete(commentId);
  }
  return threads;
}

/** 按记录查评论的表，只查计划里那几条记录。 */
function rowsOf(
  document: OpenDocument,
  threads: ReadonlyMap<string, Part[]>,
): Array<NonNullable<Part["place"]>> | null {
  if (document.online?.abilities.comments?.by !== "row") return null;
  const rows = [...threads.values()].flatMap((parts) => parts.flatMap(({ place }) => place ?? []));
  return [...new Map(rows.map((row) => [`${row.gridId} ${row.rowId}`, row])).values()];
}
