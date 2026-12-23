import { type InboxDb, statement } from "./database.js";
import { beginDraft, findDraft } from "./draftStore.js";
import { findItem, noteContentChanged } from "./itemStore.js";
import { enqueue } from "./jobStore.js";
import type { MessageRow } from "./messageStore.js";
import { readSettings } from "./settingsStore.js";

/** 整理和起草时带上事项之前的这么多条，和 triage.ts、drafting.ts 一致。 */
const EARLIER_MESSAGES = 20;

type Source = Pick<MessageRow, "id" | "conversation_id" | "thread_id" | "item_id" | "sent_at">;

/**
 * 一条消息撤回了。它的话可能已经写进一句话、待办、摘要和草稿，只删正文的话这些地方还留着，
 * AI 草稿甚至会把它再发出去，所以和删正文在同一个事务里清掉；正在写的也作废。
 * 要在删正文之前调用：引用它的消息之后就找不到了。返回要重新整理的事项。
 */
export function forgetMessage(db: InboxDb, message: MessageRow, now: number): string[] {
  const sources: Source[] = [message, ...listQuoting(db, message)];
  clearDigests(db, message, sources);
  const items = [...new Set(sources.flatMap((source) => itemsSeeing(db, source)))];
  for (const itemId of items) {
    noteContentChanged(db, itemId, true, now);
    clearDraft(db, itemId, now);
  }
  return items;
}

/** 引用了它的消息，带着它的一段原话。 */
function listQuoting(db: InboxDb, message: MessageRow): Source[] {
  return statement(
    db,
    `SELECT id, conversation_id, thread_id, item_id, sent_at FROM messages
      WHERE conversation_id = ? AND sent_at >= ?
        AND CASE WHEN json_valid(quote) THEN json_extract(quote, '$.messageId') END = ?`,
  ).all(message.conversation_id, message.sent_at, message.remote_id) as unknown as Source[];
}

/** 整理或起草时看得到它的事项：它所在的，以及“之前的对话”里有它的后面几个。 */
function itemsSeeing(db: InboxDb, message: Source): string[] {
  const rows = statement(
    db,
    `SELECT id FROM items i
      WHERE conversation_id = :conversationId AND (id = :itemId OR (thread_id IS :threadId
        AND last_message_at >= (SELECT COALESCE(MAX(first_message_at), 0) FROM items
          WHERE conversation_id = :conversationId AND thread_id IS :threadId
            AND first_message_at <= :sentAt)
        AND (SELECT COUNT(*) FROM (SELECT 1 FROM messages
          WHERE conversation_id = :conversationId AND thread_id IS :threadId
            AND sent_at > :sentAt AND sent_at < i.first_message_at
          LIMIT ${EARLIER_MESSAGES})) < ${EARLIER_MESSAGES}))`,
  ).all({
    conversationId: message.conversation_id,
    threadId: message.thread_id,
    itemId: message.item_id,
    sentAt: message.sent_at,
  }) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** 用户写的是他自己的话，不动，只标成过时。AI 写的清空，事项还没处理完就照原来的要求再写一份。 */
function clearDraft(db: InboxDb, itemId: string, now: number): void {
  const item = findItem(db, itemId);
  const draft = findDraft(db, itemId);
  if (!item || !draft) return;
  const byUser = draft.written_by === "user";
  const pending = item.status === "open" || item.status === "snoozed";
  if (byUser) db.prepare("UPDATE drafts SET based_on_message_id = '' WHERE id = ?").run(draft.id);
  else db.prepare("UPDATE drafts SET text = '', citations = '[]' WHERE id = ?").run(draft.id);
  if (draft.status === "writing" || (!byUser && pending && readSettings(db).model !== null)) {
    beginDraft(db, item, { instruction: draft.instruction, automatic: false }, now);
    enqueue(db, { kind: "draft", targetId: itemId }, now);
  } else if (!byUser) db.prepare("DELETE FROM drafts WHERE id = ?").run(draft.id);
}

/** 写好的摘要去掉依据是它的要点和待办；正在写的收回认领，写完也不采用，重新读一遍再写。 */
function clearDigests(db: InboxDb, message: MessageRow, sources: readonly Source[]): void {
  const covering = "conversation_id = :conversationId AND to_at > :sentAt";
  const range = { conversationId: message.conversation_id, sentAt: message.sent_at };
  db.prepare(
    `UPDATE digests SET
      points = (SELECT json_group_array(json(p.value)) FROM json_each(digests.points) p
        WHERE p.type = 'object' AND NOT EXISTS (
          SELECT 1 FROM json_each(p.value, '$.messageIds') cited
            JOIN json_each(:ids) gone ON gone.value = cited.value)),
      todos = (SELECT json_group_array(json(t.value)) FROM json_each(digests.todos) t
        WHERE t.type = 'object' AND NOT EXISTS (
          SELECT 1 FROM json_each(:ids) gone
            WHERE gone.value = json_extract(t.value, '$.messageId')))
    WHERE ${covering} AND json_valid(points) AND json_valid(todos)`,
  ).run({ ...range, ids: JSON.stringify(sources.map((source) => source.id)) });
  db.prepare(
    `UPDATE jobs SET claimed_by = NULL, claimed_at = NULL
    WHERE kind = 'digest' AND target_id IN (SELECT id FROM digests WHERE ${covering})`,
  ).run(range);
}
