import { randomUUID } from "node:crypto";
import { INBOX_LIMITS, type InboxMessage, plainLabel } from "@mcode/shared";
import type { RemoteMessage } from "#src/connectors/messages.js";
import { type InboxDb, statement } from "./database.js";
import { ATTACHMENTS, type JsonReader, QUOTE, type StoredQuote } from "./jsonColumns.js";
import { clip, normalizeForSearch } from "./searchText.js";

const MAX_NAME_CHARS = 200;
const MAX_QUOTE_CHARS = 500;
const MAX_ATTACHMENTS = 50;

export interface MessageRow {
  /** 同一毫秒的几条按收到的先后排。 */
  row_id: number;
  id: string;
  conversation_id: string;
  remote_id: string;
  thread_id: string | null;
  item_id: string | null;
  sender_id: string;
  sender_name: string | null;
  sender_kind: RemoteMessage["sender"]["kind"];
  mine: number;
  mentions_me: number;
  mentions_all: number;
  sent_at: number;
  updated_at: number;
  kind: RemoteMessage["kind"];
  text: string;
  truncated: number;
  quote: string | null;
  attachments: string;
  recalled: number;
  read: number | null;
  sent_here: InboxMessage["sentHere"];
  from_history: number;
}

/** poll 定时收取；history 翻看历史；refresh 重新核对已有的消息。 */
export type MessageSource = "poll" | "history" | "refresh";

/** arrived 第一次收到；edited 正文变了；recalled 撤回了；read 刚在平台上读过。 */
export type MessageChange = "arrived" | "edited" | "recalled" | "read" | "none";

export interface SavedMessage {
  row: MessageRow;
  change: MessageChange;
}

/** 按 (会话, 平台 id) 写入，重复写入没有副作用；较旧的内容不覆盖较新的，撤回之后不再恢复。 */
export function saveMessage(
  db: InboxDb,
  conversationId: string,
  message: RemoteMessage,
  source: MessageSource,
): SavedMessage {
  const existing = findRemoteMessage(db, conversationId, message.id);
  if (!existing) {
    const row = insertMessage(db, conversationId, message, source === "history");
    return { row, change: "arrived" };
  }
  const arrived = existing.from_history === 1 && source === "poll";
  // 收取时会多查一次谁被 @ 了、发送者是不是真人；翻看历史时没有查，同一个版本也以收取的为准。
  const newer = message.updatedAt - existing.updated_at;
  const change = updateMessage(db, existing, message, newer > 0 || (arrived && newer === 0));
  if (arrived) statement(db, "UPDATE messages SET from_history = 0 WHERE id = ?").run(existing.id);
  return {
    row: arrived || change !== "none" ? getMessage(db, existing.id)! : existing,
    change: arrived ? "arrived" : change,
  };
}

function insertMessage(
  db: InboxDb,
  conversationId: string,
  message: RemoteMessage,
  fromHistory: boolean,
): MessageRow {
  const id = randomUUID();
  statement(
    db,
    `INSERT INTO messages (id, conversation_id, remote_id, thread_id, sender_id, sender_name,
      sender_kind, mine, mentions_me, mentions_all, sent_at, updated_at, kind, text, truncated,
      quote, attachments, search_text, recalled, read, from_history)
    VALUES (:id, :conversationId, :remoteId, :threadId, :senderId, :senderName, :senderKind, :mine,
      :mentionsMe, :mentionsAll, :sentAt, :updatedAt, :kind, :text, :truncated, :quote,
      :attachments, :searchText, :recalled, :read, :fromHistory)`,
  ).run({
    ...columnsOf(db, conversationId, message),
    id,
    conversationId,
    remoteId: message.id,
    recalled: Number(message.recalled),
    fromHistory: Number(fromHistory),
  });
  return getMessage(db, id)!;
}

function updateMessage(
  db: InboxDb,
  existing: MessageRow,
  message: RemoteMessage,
  overwrite: boolean,
): MessageChange {
  if (existing.recalled === 1) return "none";
  if (message.recalled) {
    recallMessage(db, existing, message.updatedAt);
    return "recalled";
  }
  if (overwrite) {
    const columns = columnsOf(db, existing.conversation_id, message);
    statement(
      db,
      `UPDATE messages SET thread_id = COALESCE(:threadId, thread_id), sender_id = :senderId,
        sender_name = COALESCE(:senderName, sender_name), sender_kind = :senderKind, mine = :mine,
        mentions_me = :mentionsMe, mentions_all = :mentionsAll, sent_at = :sentAt,
        updated_at = :updatedAt, kind = :kind, text = :text, truncated = :truncated,
        quote = :quote, attachments = :attachments, search_text = :searchText,
        read = COALESCE(NULLIF(read, 0), :read)
      WHERE id = :id`,
    ).run({ ...columns, id: existing.id });
    // 平台只是补了更新时间、内容没有变的不算编辑，否则确认框里的内容会白白作废一次。
    if (isDifferent(existing, columns)) return "edited";
  }
  if (message.read !== true || existing.read === 1) return "none";
  statement(db, "UPDATE messages SET read = 1 WHERE id = ?").run(existing.id);
  return "read";
}

function isDifferent(existing: MessageRow, now: ReturnType<typeof columnsOf>): boolean {
  return (
    existing.text !== now.text ||
    existing.kind !== now.kind ||
    existing.attachments !== now.attachments ||
    existing.mentions_me !== now.mentionsMe ||
    existing.mentions_all !== now.mentionsAll
  );
}

/** 删掉正文，留一行说明撤回过；别人引用它时带的那一段也要删。 */
export function recallMessage(db: InboxDb, message: MessageRow, at: number): void {
  statement(
    db,
    `UPDATE messages SET recalled = 1, updated_at = MAX(updated_at, ?), text = '', truncated = 0,
      quote = NULL, attachments = '[]', search_text = '' WHERE id = ?`,
  ).run(at, message.id);
  statement(
    db,
    `UPDATE messages SET quote = NULL WHERE conversation_id = ?
      AND CASE WHEN json_valid(quote) THEN json_extract(quote, '$.messageId') END = ?`,
  ).run(message.conversation_id, message.remote_id);
}

function columnsOf(db: InboxDb, conversationId: string, message: RemoteMessage) {
  const text = message.recalled ? "" : clip(message.text, INBOX_LIMITS.maxMessageChars);
  const senderName = labelOf(message.sender.name);
  const attachments = message.recalled
    ? []
    : message.attachments
        .slice(0, MAX_ATTACHMENTS)
        .map(({ name, sizeBytes }) => ({ name: plainLabel(name, MAX_NAME_CHARS), sizeBytes }));
  const searchable = [senderName ?? "", text, ...attachments.map(({ name }) => name)];
  return {
    threadId: message.threadId,
    senderId: message.sender.id,
    senderName,
    senderKind: message.sender.kind,
    mine: Number(message.mine),
    mentionsMe: Number(message.mentionsMe),
    mentionsAll: Number(message.mentionsAll),
    sentAt: message.sentAt,
    updatedAt: message.updatedAt,
    kind: message.kind,
    text,
    truncated: Number(!message.recalled && text.length < message.text.length),
    quote: quoteOf(db, conversationId, message),
    attachments: JSON.stringify(attachments),
    // 换行隔开：归一化会去掉它，但名字和正文分别处理，避免跨两段匹配。
    searchText: message.recalled ? "" : searchable.map(normalizeForSearch).join("\n"),
    read: message.read === null ? null : Number(message.read),
  };
}

/** 平台给的名字；只剩看不见的字符时当作没有给。 */
function labelOf(name: string | null): string | null {
  return (name && plainLabel(name, MAX_NAME_CHARS)) || null;
}

function quoteOf(db: InboxDb, conversationId: string, message: RemoteMessage): string | null {
  const { quote } = message;
  if (!quote || message.recalled) return null;
  if (quote.messageId && findRemoteMessage(db, conversationId, quote.messageId)?.recalled === 1)
    return null;
  return JSON.stringify({
    messageId: quote.messageId,
    senderName: labelOf(quote.senderName),
    text: clip(quote.text, MAX_QUOTE_CHARS),
  } satisfies StoredQuote);
}

const COLUMNS = `rowid AS row_id, id, conversation_id, remote_id, thread_id, item_id, sender_id,
  sender_name, sender_kind, mine, mentions_me, mentions_all, sent_at, updated_at, kind, text,
  truncated, quote, attachments, recalled, read, sent_here, from_history`;

export function getMessage(db: InboxDb, id: string): MessageRow | null {
  const row = statement(db, `SELECT ${COLUMNS} FROM messages WHERE id = ?`).get(id);
  return (row as MessageRow | undefined) ?? null;
}

export function findRemoteMessage(
  db: InboxDb,
  conversationId: string,
  remoteId: string,
): MessageRow | null {
  const row = statement(
    db,
    `SELECT ${COLUMNS} FROM messages WHERE conversation_id = ? AND remote_id = ?`,
  ).get(conversationId, remoteId);
  return (row as MessageRow | undefined) ?? null;
}

/** 同一个会话的同一个话题；itemId 是话题建立之前就归进来的那几条，也要显示。 */
export interface MessageScope {
  conversationId: string;
  threadId: string | null;
  itemId: string;
  /** 毫秒，不含：同一个话题里下一个事项从这里开始。null 表示到最新。 */
  until: number | null;
}

/** 从 before 往前最近的若干条，返回时从早到晚。 */
export function listMessages(
  db: InboxDb,
  scope: MessageScope,
  options: { before: Pick<MessageRow, "sent_at" | "row_id"> | null; limit: number },
): MessageRow[] {
  const rows = statement(
    db,
    `SELECT ${COLUMNS} FROM messages
      WHERE conversation_id = :conversationId AND (thread_id IS :threadId OR item_id = :itemId)
        AND sent_at <= :beforeAt AND (sent_at < :beforeAt OR rowid < :beforeRow)
      ORDER BY sent_at DESC, rowid DESC LIMIT :limit`,
  ).all({
    conversationId: scope.conversationId,
    threadId: scope.threadId,
    itemId: scope.itemId,
    beforeAt: options.before?.sent_at ?? scope.until ?? Number.MAX_SAFE_INTEGER,
    beforeRow: options.before?.row_id ?? 0,
    limit: options.limit,
  }) as unknown as MessageRow[];
  return rows.reverse();
}

/** 一段时间里的全部消息，不分话题，从早到晚。to 不含。 */
export function listRange(
  db: InboxDb,
  conversationId: string,
  range: { from: number; to: number },
): MessageRow[] {
  return statement(
    db,
    `SELECT ${COLUMNS} FROM messages WHERE conversation_id = ? AND sent_at >= ? AND sent_at < ?
      ORDER BY sent_at, rowid`,
  ).all(conversationId, range.from, range.to) as unknown as MessageRow[];
}

/** 平台一般只允许撤回一两天内的消息；刚核对过、刚收到的不用再问。 */
const REFRESH_WITHIN_MS = 2 * 24 * 60 * 60_000;
const REFRESH_INTERVAL_MS = 5 * 60_000;
const MAX_REFRESH = 50;

/** 事项里值得重新核对的消息，新的在前。 */
export function listRefreshable(db: InboxDb, itemId: string, now: number): MessageRow[] {
  return statement(
    db,
    `SELECT ${COLUMNS} FROM messages WHERE item_id = ? AND recalled = 0 AND sent_at > ?
        AND MAX(sent_at, COALESCE(refreshed_at, 0)) < ?
      ORDER BY sent_at DESC, rowid DESC LIMIT ${MAX_REFRESH}`,
  ).all(itemId, now - REFRESH_WITHIN_MS, now - REFRESH_INTERVAL_MS) as unknown as MessageRow[];
}

export function noteRefreshed(db: InboxDb, messages: readonly MessageRow[], now: number): void {
  statement(
    db,
    "UPDATE messages SET refreshed_at = ? WHERE id IN (SELECT value FROM json_each(?))",
  ).run(now, JSON.stringify(messages.map((message) => message.id)));
}

export function toMessage(row: MessageRow, json: JsonReader): InboxMessage {
  const quote = json.read(QUOTE, row.quote, row.id);
  return {
    id: row.id,
    senderName: row.sender_name,
    mine: row.mine === 1,
    mentionsMe: row.mentions_me === 1,
    sentAt: row.sent_at,
    kind: row.kind,
    text: row.text,
    truncated: row.truncated === 1,
    quote: quote && { senderName: quote.senderName, text: quote.text },
    attachments: json.read(ATTACHMENTS, row.attachments, row.id),
    edited: row.recalled === 0 && row.updated_at > row.sent_at,
    recalled: row.recalled === 1,
    sentHere: row.sent_here,
  };
}
