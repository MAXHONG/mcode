import { randomUUID } from "node:crypto";
import { InboxError, type InboxIssue, type InboxMessage, type InboxSend } from "@mcode/shared";
import { type InboxDb, statement } from "./database.js";
import { deleteSentDraft } from "./draftStore.js";
import { markReplied } from "./itemStore.js";
import { ISSUE, type JsonReader } from "./jsonColumns.js";
import { findRemoteMessage, type MessageRow } from "./messageStore.js";
import { normalizeForSearch } from "./searchText.js";

/** 比一次发送的总时限长得多；还停在“正在发送”说明那个进程已经退出，没有人知道结果。 */
export const SEND_STALE_MS = 3 * 60_000;
/** 在平台上看到的消息和这里的发送相差不超过这么久，才可能是同一条；两边的时钟会差几分钟。 */
const MATCH_WINDOW_MS = 10 * 60_000;

export interface SendRow {
  request_id: string;
  kind: "reply" | "auto-reply" | "agent";
  account_id: string;
  conversation_id: string | null;
  item_id: string | null;
  draft_id: string | null;
  /** 发送时看到的最后一条对方消息。 */
  last_message_id: string | null;
  text: string;
  idempotency_key: string;
  status: InboxSend["status"];
  uncertain: number;
  issue: string | null;
  remote_message_id: string | null;
  started_at: number;
  finished_at: number | null;
}

export type SendOutcome =
  | { status: "sent"; remoteMessageId: string | null }
  | { status: "unknown" }
  /** issue 为 null：用户核对过，说没有发出。 */
  | { status: "failed"; issue: InboxIssue | null };

/** 开始发送前先落库。同一个事项同时只能有一条正在发送，另有唯一索引兜底。 */
export function insertSend(
  db: InboxDb,
  send: Pick<
    SendRow,
    | "request_id"
    | "kind"
    | "account_id"
    | "conversation_id"
    | "item_id"
    | "draft_id"
    | "last_message_id"
    | "text"
    | "idempotency_key"
  >,
  now: number,
): SendRow {
  const sending = statement(db, "SELECT 1 FROM sends WHERE item_id = ? AND status = 'sending'").get(
    send.item_id,
  );
  if (sending) throw new InboxError("busy");
  statement(
    db,
    `INSERT INTO sends (request_id, kind, account_id, conversation_id, item_id, draft_id,
      last_message_id, text, idempotency_key, status, started_at)
    VALUES (:request_id, :kind, :account_id, :conversation_id, :item_id, :draft_id,
      :last_message_id, :text, :idempotency_key, 'sending', :now)`,
  ).run({ ...send, now });
  return findSend(db, send.request_id)!;
}

/**
 * 上一次没有发出、现在原样再发的，沿用那次的去重值：万一其实发出去了，平台不会再发一遍。
 * 文字改过的必须换新的，否则平台会当成同一条，返回成功却没有发出新的文字。
 */
export function resendKey(
  previous: Pick<SendRow, "status" | "text" | "idempotency_key"> | null,
  text: string,
): string {
  return previous?.status === "failed" && previous.text === text
    ? previous.idempotency_key
    : randomUUID();
}

export function findSend(db: InboxDb, requestId: string): SendRow | null {
  const row = statement(db, "SELECT * FROM sends WHERE request_id = ?").get(requestId);
  return (row as SendRow | undefined) ?? null;
}

/**
 * 这个事项最近一次由本人确认的发送。先后看登记的顺序：电脑的钟快过又调回来时，按时间会把以前的当成
 * 最近的，不确定的那次就被挡在后面，没有核对就能再发一遍。
 */
export function latestReply(db: InboxDb, itemId: string): SendRow | null {
  const row = statement(
    db,
    "SELECT * FROM sends WHERE item_id = ? AND kind = 'reply' ORDER BY rowid DESC LIMIT 1",
  ).get(itemId);
  return (row as SendRow | undefined) ?? null;
}

/**
 * 写入结果，返回库里现在的样子；账号已经移除时为 null。已经有结论的（多半是用户核对后说的）不改，
 * 只有平台确认发出了例外：那时用户说没有发出也不算数，否则他改了字再发，对方会收到两条。
 */
export function finishSend(
  db: InboxDb,
  requestId: string,
  outcome: SendOutcome,
  now: number,
): SendRow | null {
  const row = findSend(db, requestId);
  if (!row) return null;
  const settled = row.status === "sent" || row.status === "failed";
  if (settled && outcome.status !== "sent") return row;
  // 等结果的时候已经收到了这条消息，那就是发出去了。
  const sent = outcome.status === "sent" || row.remote_message_id !== null;
  const status = sent ? "sent" : outcome.status;
  statement(
    db,
    `UPDATE sends SET status = :status, issue = :issue, finished_at = :now,
      uncertain = MAX(uncertain, :uncertain),
      remote_message_id = COALESCE(remote_message_id, :remoteMessageId)
    WHERE request_id = :requestId`,
  ).run({
    requestId,
    status,
    issue:
      !sent && outcome.status === "failed" && outcome.issue ? JSON.stringify(outcome.issue) : null,
    uncertain: Number(status === "unknown"),
    remoteMessageId: outcome.status === "sent" ? outcome.remoteMessageId : null,
    now,
  });
  const finished = findSend(db, requestId)!;
  if (sent) settleSent(db, finished, now);
  return finished;
}

/** 确实发出去了：事项变成已回复，草稿不再需要。期间改过的草稿和新来的消息都留着。 */
function settleSent(db: InboxDb, row: SendRow, now: number): void {
  if (row.kind !== "reply" || !row.item_id) return;
  markReplied(db, row.item_id, row.last_message_id, now);
  if (row.draft_id) deleteSentDraft(db, row.draft_id, row.text);
}

/** 进程中断留下的“正在发送”改成“不确定”；已经收到自己那条的，finishSend 会算作发出去了。返回有没有改。 */
export function expireSends(db: InboxDb, now: number): boolean {
  const expired = statement(
    db,
    `SELECT request_id FROM sends
      WHERE status = 'sending' AND ABS(? - started_at) > ${SEND_STALE_MS}`,
  ).all(now) as Array<{ request_id: string }>;
  for (const row of expired) finishSend(db, row.request_id, { status: "unknown" }, now);
  return expired.length > 0;
}

/** 还在等结果的里面，最早一条什么时候算中断；没有时为 null。 */
export function nextExpiry(db: InboxDb): number | null {
  const { at } = statement(
    db,
    "SELECT MIN(started_at) AS at FROM sends WHERE status = 'sending'",
  ).get() as { at: number | null };
  return at === null ? null : at + SEND_STALE_MS;
}

/**
 * 收到本人的一条消息时，看它是不是从这里发出去的，返回怎么发的。平台没有给消息 id 时按同一个会话、
 * 差不多的时间、同样的文字对上。之前不确定的，收到了就说明其实发出去了；只会这样改，不会引起重发。
 */
export function matchSend(db: InboxDb, message: MessageRow, now: number): InboxMessage["sentHere"] {
  const candidates = statement(
    db,
    `SELECT * FROM sends WHERE conversation_id = :conversationId
        AND (remote_message_id = :remoteId OR (remote_message_id IS NULL
          AND ABS(started_at - :sentAt) < ${MATCH_WINDOW_MS}
          AND (status <> 'failed' OR uncertain = 1)))
      ORDER BY remote_message_id IS NULL, started_at, rowid`,
  ).all({
    conversationId: message.conversation_id,
    remoteId: message.remote_id,
    sentAt: message.sent_at,
  }) as unknown as SendRow[];
  const text = normalizeForSearch(message.text);
  const send = candidates.find(
    (row) => row.remote_message_id !== null || normalizeForSearch(row.text) === text,
  );
  if (!send) return null;
  // 正在发送的等它自己写结果，那时会看到这个 id。
  statement(
    db,
    `UPDATE sends SET remote_message_id = :remoteId,
      status = CASE status WHEN 'sending' THEN status ELSE 'sent' END,
      issue = CASE status WHEN 'sending' THEN issue ELSE NULL END
    WHERE request_id = :requestId`,
  ).run({ remoteId: message.remote_id, requestId: send.request_id });
  if (send.status === "unknown" || send.status === "failed") settleSent(db, send, now);
  const sentHere = send.kind === "auto-reply" ? "auto-reply" : "confirmed";
  statement(db, "UPDATE messages SET sent_here = ? WHERE id = ?").run(sentHere, message.id);
  return sentHere;
}

/**
 * 平台给了消息 id 时马上把这条显示出来，不等下一次收取。时间先按排在最后算，
 * updated_at 为 0，收到平台那一份时整行以它为准。
 */
export function insertSentMessage(
  db: InboxDb,
  send: SendRow,
  threadId: string | null,
  now: number,
): void {
  const { conversation_id: conversationId, remote_message_id: remoteId } = send;
  if (!conversationId || !remoteId || findRemoteMessage(db, conversationId, remoteId)) return;
  statement(
    db,
    `INSERT INTO messages (id, conversation_id, remote_id, thread_id, sender_id, sender_kind, mine,
      mentions_me, mentions_all, sent_at, updated_at, kind, text, truncated, attachments,
      search_text, sent_here)
    SELECT :id, :conversationId, :remoteId, :threadId, '', 'user', 1, 0, 0,
      MAX(:now, COALESCE(MAX(sent_at), 0)), 0, 'text', :text, 0, '[]', :searchText, :sentHere
    FROM messages WHERE conversation_id = :conversationId`,
  ).run({
    id: randomUUID(),
    conversationId,
    remoteId,
    threadId,
    text: send.text,
    searchText: normalizeForSearch(send.text),
    sentHere: send.kind === "auto-reply" ? "auto-reply" : "confirmed",
    now,
  });
}

export function toSend(row: SendRow, json: JsonReader, now: number): InboxSend {
  // 只读时不改库，先按中断显示；下一次写入会改过来。
  const stale = row.status === "sending" && Math.abs(now - row.started_at) > SEND_STALE_MS;
  const interrupted = row.remote_message_id === null ? "unknown" : "sent";
  return {
    requestId: row.request_id,
    status: stale ? interrupted : row.status,
    text: row.text,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    issue: json.read(ISSUE, row.issue, row.request_id),
  };
}
