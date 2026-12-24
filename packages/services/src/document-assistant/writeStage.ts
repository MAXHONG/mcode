import { ConnectorError, type ConnectorIssue, type EditAction } from "@mcode/shared";
import { runAdjustStage } from "./adjustStage.js";
import { ChangeWriter } from "./changeWriter.js";
import { closingNote } from "./closingNote.js";
import { CommentWriter } from "./commentWriter.js";
import { Composer } from "./composer.js";
import type { AssistantDb } from "./database.js";
import { listDocuments } from "./documentStore.js";
import type { DocumentAccess } from "./documentAccess.js";
import { ensureVersion } from "./documentVersions.js";
import { postExtraCard } from "./extraCards.js";
import { readJson } from "./jsonColumns.js";
import { listChanges, updateChange } from "./ledgerStore.js";
import { nextPending } from "./pendingChanges.js";
import { type ItemRow, listItems, workOf } from "./planStore.js";
import { readyNow, skipIncompleteRows } from "./rowOrder.js";
import { issueText } from "./stepBooking.js";
import { recheckUnknown, settleSteps } from "./stepSettler.js";
import type { TaskSession } from "./taskSession.js";
import { ClaimLost, DocumentFailed } from "./taskStop.js";
import { originalsUntil, updateTask } from "./taskStore.js";
import { hasNewWords } from "./threadStore.js";
import { runToolbox } from "./toolbox.js";

/** 同一篇里先改内容再加行，最后才排序和删除：前面的会让行号、顺序变，后面的要以最新的为准。 */
const RANKS: Readonly<Record<EditAction, number>> = {
  "set-text": 0,
  "set-values": 0,
  "insert-text": 1,
  "add-rows": 1,
  reply: 2,
  resolve: 2,
  "add-view": 3,
  sort: 4,
  remove: 5,
};

/** 做用户同意了的几项，直到每一处都有结果，或者要再问用户。每一次发出之前同意都从库里重读，不看这里。 */
export async function runWriteStage(session: TaskSession): Promise<void> {
  const { taskId, memory } = session;
  await settleSteps(session, { mayResend: true });
  memory.book.forget();
  const toolbox = await runToolbox(session);
  const { reading, access } = toolbox;
  const composer = new Composer(session, toolbox);
  const writer = new ChangeWriter(session, reading);
  const comments = new CommentWriter(session, reading, writer);

  const doNext = async (item: ItemRow): Promise<void> => {
    const document = await access.toWrite(item.document);
    // 只是回复、标成已解决时，正文没有变，不用存版本。
    if (await session.read((db) => hasContentChange(db, taskId, item.document))) {
      const version = await ensureVersion(session, document);
      if (version === "failed") return;
      if (version === "forbidden")
        throw new DocumentFailed(new ConnectorError("document-forbidden"));
    }
    if (workOf(item)?.kind === "comments") return comments.write(document);
    const pending = await session.save((db) => {
      skipIncompleteRows(db, item, Date.now());
      return nextPending(db, item);
    });
    if (pending) await writer.write(document, pending);
    else if (item.written_later === 1) await composer.next(document, item);
  };

  for (;;) {
    await session.checkpoint();
    if (await session.read((db) => hasNewWords(db, taskId))) {
      await runAdjustStage(session);
      continue;
    }
    const item = await session.read((db) => nextItem(db, taskId));
    if (item)
      try {
        await doNext(item);
      } catch (error) {
        if (!(error instanceof DocumentFailed)) throw error;
        await failDocument(session, item.document, error.issue.toIssue());
      }
    else if (await finish(session, comments, access)) return;
  }
}

/** 接下来做哪一项：先写要现写内容的。没存成版本的那一篇先放着，最后一起问。 */
function nextItem(db: AssistantDb, taskId: string): ItemRow | null {
  const unsaved = new Set(
    listDocuments(db, taskId).flatMap(({ number, version_state: state }) =>
      state === "failed" ? [number] : [],
    ),
  );
  const items = listItems(db, taskId, "approved")
    .filter(({ document }) => !unsaved.has(document))
    .sort(
      (left, right) =>
        left.document - right.document ||
        RANKS[left.action] - RANKS[right.action] ||
        right.written_later - left.written_later,
    );
  return items.find((item) => readyNow(db, item).length > 0) ?? null;
}

function hasContentChange(db: AssistantDb, taskId: string, document: number): boolean {
  return listChanges(db, taskId, "ready").some(
    (change) => change.document === document && RANKS[change.action] !== RANKS.reply,
  );
}

/** 只和这一篇有关：剩下的几处都记成没有写成，接着做别的。 */
async function failDocument(
  session: TaskSession,
  document: number,
  issue: ConnectorIssue,
): Promise<void> {
  await session.save((db) => {
    const at = Date.now();
    for (const change of listChanges(db, session.taskId, "ready"))
      if (change.document === document)
        updateChange(db, change.id, {
          state: "not-applied",
          reason: "refused",
          issue: issueText(issue),
          at,
        });
  });
}

/** 每一处都有结果了：说不清的再核对一次，看有没有新评论，然后问剩下的，或者结束。 */
async function finish(
  session: TaskSession,
  comments: CommentWriter,
  access: DocumentAccess,
): Promise<boolean> {
  const { taskId } = session;
  await recheckUnknown(session);
  const newComments = await countNewComments(session, comments, access);
  const isAsking = await session.save((db, task) => {
    if (hasNewWords(db, taskId)) return null;
    const now = Date.now();
    updateTask(db, taskId, { new_comments: newComments }, now);
    if (!postExtraCard(db, taskId, now)) return false;
    session.leave(db, task, { state: "waiting" }, now);
    return true;
  });
  if (isAsking !== false) return isAsking ?? false;
  const note = await closingNote(session);
  return session.save((db, task) => {
    if (hasNewWords(db, taskId) || nextItem(db, taskId)) return false;
    const now = Date.now();
    session.leave(
      db,
      task,
      {
        state: "done",
        note,
        originals_until: originalsUntil(now),
        finished_at: now,
      },
      now,
    );
    return true;
  });
}

/** 只是提醒，查不到就不提醒，不影响已经做完的。 */
async function countNewComments(
  session: TaskSession,
  comments: CommentWriter,
  access: DocumentAccess,
): Promise<number> {
  const documents = await session.read((db) =>
    listDocuments(db, session.taskId).filter(({ comment_ids: ids }) => ids !== null),
  );
  let count = 0;
  for (const { number, comment_ids: ids } of documents)
    try {
      count += await comments.countNew(
        await access.get(number),
        new Set(readJson<string[]>(ids, [])),
      );
    } catch (error) {
      if (error instanceof ClaimLost) throw error;
    }
  return count;
}
