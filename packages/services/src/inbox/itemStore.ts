import { randomUUID } from "node:crypto";
import {
  type InboxCategory,
  InboxError,
  type InboxItemEdit,
  type InboxItemStatus,
  type InboxItemSummary,
} from "@mcode/shared";
import type { ConversationRow } from "./conversationStore.js";
import { type InboxDb, statement } from "./database.js";
import { FOLLOW_UP_MS, isRelevant, moreUrgent, REOPEN_MS, ruleCategory } from "./itemRules.js";
import { isKnownAgent } from "./knownAgents.js";
import type { MessageRow, MessageScope } from "./messageStore.js";

export interface ItemRow {
  id: string;
  conversation_id: string;
  thread_id: string | null;
  category: InboxCategory;
  category_edited: number;
  /** 稍后处理到了时间就算待处理，库里不改，见 effectiveStatus。 */
  status: InboxItemStatus;
  snoozed_until: number | null;
  /** null 表示有还没看过的消息。不和消息时间比较：平台和本机的时钟可能差几分钟。 */
  seen_at: number | null;
  summary: string | null;
  todos: string;
  question: string | null;
  first_message_id: string;
  first_message_at: number;
  /** 最后一条对方的消息；本人发的不算。 */
  last_message_id: string;
  last_message_at: number;
  message_count: number;
  content_revision: number;
  triage: InboxItemSummary["triage"];
  triage_issue: string | null;
  updated_at: number;
}

export function findItem(db: InboxDb, id: string): ItemRow | null {
  return (statement(db, "SELECT * FROM items WHERE id = ?").get(id) as ItemRow | undefined) ?? null;
}

export function requireItem(db: InboxDb, id: string): ItemRow {
  const row = findItem(db, id);
  if (!row) throw new InboxError("not-found");
  return row;
}

export function effectiveStatus(
  row: Pick<ItemRow, "status" | "snoozed_until">,
  now: number,
): InboxItemStatus {
  return row.status === "snoozed" && (row.snoozed_until ?? 0) <= now ? "open" : row.status;
}

/** 这个事项显示哪些消息：同一个话题里，到下一个事项开始之前。 */
export function scopeOf(db: InboxDb, item: ItemRow): MessageScope {
  const next = statement(
    db,
    `SELECT MIN(first_message_at) AS at FROM items
      WHERE conversation_id = ? AND thread_id IS ? AND first_message_at > ?`,
  ).get(item.conversation_id, item.thread_id, item.last_message_at) as { at: number | null };
  return {
    conversationId: item.conversation_id,
    threadId: item.thread_id,
    itemId: item.id,
    until: next.at,
  };
}

/** 把刚收到的消息放进事项，返回那个事项的 id；和本人无关时返回 null。 */
export function fileMessage(
  db: InboxDb,
  conversation: ConversationRow,
  message: MessageRow,
  now: number,
): string | null {
  if (message.mine === 1 || message.recalled === 1 || message.kind === "system") return null;
  const relevant = isRelevant(conversation, message);
  const item = relevant ? itemToExtend(db, message) : continuedItem(db, conversation, message);
  if (!item && !relevant) return null;
  const category = ruleCategory(conversation, message, isKnownAgent(db, message));
  const itemId = item?.id ?? randomUUID();
  if (item) {
    // 接着说的那几句没有 @ 本人，仍然属于原来那件事，不能因此降成“其他”。
    extendItem(db, item, message, relevant ? category : item.category, now);
  } else {
    statement(
      db,
      `INSERT INTO items (id, conversation_id, thread_id, category, status, seen_at,
        first_message_id, first_message_at, last_message_id, last_message_at, message_count,
        triage, created_at, updated_at)
      VALUES (:id, :conversationId, :threadId, :category, 'open', :seenAt, :messageId, :sentAt,
        :messageId, :sentAt, 1, 'skipped', :now, :now)`,
    ).run({
      id: itemId,
      conversationId: message.conversation_id,
      threadId: message.thread_id,
      category,
      seenAt: message.read === 1 ? now : null,
      messageId: message.id,
      sentAt: message.sent_at,
      now,
    });
  }
  statement(db, "UPDATE messages SET item_id = ? WHERE id = ?").run(itemId, message.id);
  // 消息不一定按先后收到，本人可能已经回复过了。
  settleAnswered(db, message, now);
  return itemId;
}

/** 同一个话题里没处理完的，或刚处理完不久的。“不处理”的不接，新消息另算一件事。 */
function itemToExtend(db: InboxDb, message: MessageRow): ItemRow | null {
  const row = statement(
    db,
    `SELECT * FROM items WHERE conversation_id = :conversationId AND thread_id IS :threadId
        AND (status IN ('open', 'snoozed') OR (status IN ('replied', 'done')
          AND ABS(last_message_at - :sentAt) < ${REOPEN_MS}))
      ORDER BY status IN ('open', 'snoozed') DESC, last_message_at DESC LIMIT 1`,
  ).get({
    conversationId: message.conversation_id,
    threadId: message.thread_id,
    sentAt: message.sent_at,
  });
  return (row as ItemRow | undefined) ?? null;
}

/** 群里 @ 过本人的那个人接着说的几句，不再 @ 也算同一件事。 */
function continuedItem(
  db: InboxDb,
  conversation: ConversationRow,
  message: MessageRow,
): ItemRow | null {
  if (conversation.mode !== "auto") return null;
  const row = statement(
    db,
    `SELECT i.* FROM messages m JOIN items i ON i.id = m.item_id
      WHERE m.conversation_id = :conversationId AND m.thread_id IS :threadId
        AND m.sender_id = :senderId AND m.sent_at BETWEEN :sentAt - ${FOLLOW_UP_MS} AND :sentAt
        AND i.status <> 'ignored'
      ORDER BY m.sent_at DESC, m.rowid DESC LIMIT 1`,
  ).get({
    conversationId: message.conversation_id,
    threadId: message.thread_id,
    senderId: message.sender_id,
    sentAt: message.sent_at,
  });
  return (row as ItemRow | undefined) ?? null;
}

function extendItem(
  db: InboxDb,
  item: ItemRow,
  message: MessageRow,
  category: InboxCategory,
  now: number,
): void {
  const finished = item.status === "replied" || item.status === "done";
  const latest = message.sent_at >= item.last_message_at;
  const earliest = message.sent_at < item.first_message_at;
  // 处理完又来的消息重新判断要不要处理，之前的分类说的是上一轮；用户改过的不动。
  const next = finished ? category : moreUrgent(item.category, category);
  statement(
    db,
    `UPDATE items SET status = 'open', snoozed_until = NULL, category = :category,
      seen_at = :seenAt, message_count = message_count + 1,
      first_message_id = CASE WHEN :earliest THEN :messageId ELSE first_message_id END,
      first_message_at = CASE WHEN :earliest THEN :sentAt ELSE first_message_at END,
      last_message_id = CASE WHEN :latest THEN :messageId ELSE last_message_id END,
      last_message_at = CASE WHEN :latest THEN :sentAt ELSE last_message_at END,
      content_revision = content_revision + 1, updated_at = :now
    WHERE id = :id`,
  ).run({
    id: item.id,
    category: item.category_edited === 1 ? item.category : next,
    seenAt: message.read === 1 && latest ? now : null,
    earliest: Number(earliest),
    latest: Number(latest),
    messageId: message.id,
    sentAt: message.sent_at,
    now,
  });
}

/**
 * 本人在最后一条对方消息之后说过话，就算回复了。固定自动回复不算：那不是本人处理的。
 * 返回有没有事项因此变化。
 */
export function settleAnswered(
  db: InboxDb,
  message: Pick<MessageRow, "conversation_id" | "thread_id">,
  now: number,
): boolean {
  const settled = statement(
    db,
    `UPDATE items SET status = 'replied', snoozed_until = NULL, updated_at = :now
      WHERE conversation_id = :conversationId AND thread_id IS :threadId
        AND status IN ('open', 'snoozed') AND EXISTS (
          SELECT 1 FROM messages m WHERE m.conversation_id = :conversationId
            AND m.thread_id IS :threadId AND m.sent_at >= items.last_message_at AND m.mine = 1
            AND m.recalled = 0 AND m.kind <> 'system' AND m.sent_here IS NOT 'auto-reply')`,
  ).run({
    conversationId: message.conversation_id,
    threadId: message.thread_id,
    now,
  });
  return settled.changes > 0;
}

/** 确定已经回复。lastMessageId 是回复时看到的最后一条对方消息；之后又有新消息的不改。 */
export function markReplied(
  db: InboxDb,
  itemId: string,
  lastMessageId: string | null,
  now: number,
): boolean {
  const updated = statement(
    db,
    `UPDATE items SET status = 'replied', snoozed_until = NULL,
        seen_at = COALESCE(seen_at, :now), updated_at = :now
      WHERE id = :itemId AND last_message_id = :lastMessageId AND status IN ('open', 'snoozed')`,
  ).run({ itemId, lastMessageId, now });
  return updated.changes > 0;
}

/**
 * 里面的消息被编辑或撤回：正在进行的整理作废。
 * 撤回的内容可能已经写进摘要和待办，马上清掉，不等重新整理。
 */
export function noteContentChanged(
  db: InboxDb,
  itemId: string,
  recalled: boolean,
  now: number,
): void {
  statement(
    db,
    "UPDATE items SET content_revision = content_revision + 1, updated_at = ? WHERE id = ?",
  ).run(now, itemId);
  if (recalled)
    statement(
      db,
      `UPDATE items SET summary = NULL, summary_search = '', todos = '[]', question = NULL
      WHERE id = ?`,
    ).run(itemId);
}

/** 打开或在平台上读过。还没到时间的稍后处理不算，到时间要重新提醒。返回有没有变化。 */
export function markSeen(db: InboxDb, itemId: string, now: number): boolean {
  const updated = statement(
    db,
    `UPDATE items SET seen_at = :now WHERE id = :itemId AND seen_at IS NULL
        AND NOT (status = 'snoozed' AND snoozed_until > :now)`,
  ).run({ itemId, now });
  return updated.changes > 0;
}

export function editItem(db: InboxDb, edit: InboxItemEdit, now: number): boolean {
  requireItem(db, edit.itemId);
  if (edit.kind === "seen") return markSeen(db, edit.itemId, now);
  if (edit.kind === "category")
    statement(
      db,
      "UPDATE items SET category = ?, category_edited = 1, updated_at = ? WHERE id = ?",
    ).run(edit.category, now, edit.itemId);
  else if (edit.kind === "status")
    statement(
      db,
      `UPDATE items SET status = ?, snoozed_until = NULL, seen_at = COALESCE(seen_at, ?),
        updated_at = ? WHERE id = ?`,
    ).run(edit.status, now, now, edit.itemId);
  else
    statement(
      db,
      `UPDATE items SET status = 'snoozed', snoozed_until = ?, seen_at = NULL, updated_at = ?
      WHERE id = ?`,
    ).run(edit.until, now, edit.itemId);
  return true;
}
