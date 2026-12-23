import { randomUUID } from "node:crypto";
import {
  type InboxConversation,
  type InboxConversationMode,
  type InboxConversationRef,
  InboxError,
  plainLabel,
} from "@mcode/shared";
import type {
  MessagingAccountRef,
  RemoteConversation,
  RemoteMessage,
  RemoteUnreadableReason,
} from "#src/connectors/messages.js";
import { type InboxDb, statement } from "./database.js";
import { normalizeForSearch, searchTerms } from "./searchText.js";

const MAX_TITLE_CHARS = 200;

export interface ConversationRow {
  id: string;
  account_id: string;
  remote_id: string;
  /** 平台还没有给名称时为空字符串。 */
  title: string;
  kind: InboxConversationRef["kind"];
  url: string | null;
  mode: InboxConversationMode;
  unreadable: RemoteUnreadableReason | null;
  last_message_at: number | null;
}

export function ensureAccount(db: InboxDb, account: MessagingAccountRef, now: number): void {
  statement(
    db,
    `INSERT INTO accounts (id, connector_id, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (id) DO NOTHING`,
  ).run(account.accountId, account.connector, now);
}

/**
 * 登记会话列表；用户选的“关注”“不处理”不受影响。返回是否真的有变化。
 * 平台列会话时多半不说能不能读，没有写原因只是不知道，不能把收取时发现的“读不到”清掉；
 * 真的读到里面的消息才清，见 receiveBatch。
 */
export function saveConversations(
  db: InboxDb,
  accountId: string,
  conversations: readonly RemoteConversation[],
): boolean {
  const save = statement(
    db,
    `INSERT INTO conversations
      (id, account_id, remote_id, title, title_search, kind, url, muted, unreadable)
    VALUES (:id, :accountId, :remoteId, :title, :titleSearch, :kind, :url, :muted, :unreadable)
    ON CONFLICT (account_id, remote_id) DO UPDATE SET
      title = CASE excluded.title WHEN '' THEN title ELSE excluded.title END,
      title_search = CASE excluded.title WHEN '' THEN title_search ELSE excluded.title_search END,
      kind = excluded.kind, url = excluded.url, muted = excluded.muted,
      unreadable = COALESCE(excluded.unreadable, unreadable)
    WHERE excluded.title NOT IN ('', title) OR kind <> excluded.kind
      OR url IS NOT excluded.url OR muted <> excluded.muted
      OR unreadable IS NOT COALESCE(excluded.unreadable, unreadable)`,
  );
  let changed = 0;
  for (const { id: remoteId, kind, muted, unreadable, ...remote } of conversations) {
    const title = plainLabel(remote.title, MAX_TITLE_CHARS);
    changed += Number(
      save.run({
        id: randomUUID(),
        accountId,
        remoteId,
        title,
        titleSearch: normalizeForSearch(title),
        kind,
        url: remote.url && isHttpsUrl(remote.url) ? remote.url : null,
        muted: Number(muted),
        unreadable,
      }).changes,
    );
  }
  return changed > 0;
}

/** 消息所在的会话；会话列表里还没有它时先登记，下次列会话会补上名称和链接。 */
export function conversationOf(
  db: InboxDb,
  accountId: string,
  message: Pick<RemoteMessage, "conversationId" | "conversationTitle" | "conversationKind">,
): ConversationRow {
  const existing = findRemoteConversation(db, accountId, message.conversationId);
  if (existing && (existing.title !== "" || !message.conversationTitle)) return existing;
  saveConversations(db, accountId, [
    {
      id: message.conversationId,
      title: message.conversationTitle ?? "",
      kind: message.conversationKind,
      muted: false,
      url: existing?.url ?? null,
      unreadable: null,
    },
  ]);
  return findRemoteConversation(db, accountId, message.conversationId)!;
}

/** 这次没有读到的会话。列表里还没有它时也要登记，否则界面上看不出少了什么。 */
export function markUnreadable(
  db: InboxDb,
  accountId: string,
  gap: { conversationId: string; reason: RemoteUnreadableReason },
): boolean {
  const existing = findRemoteConversation(db, accountId, gap.conversationId);
  if (!existing)
    return saveConversations(db, accountId, [
      {
        id: gap.conversationId,
        title: "",
        kind: "group",
        muted: false,
        url: null,
        unreadable: gap.reason,
      },
    ]);
  return setUnreadable(db, existing, gap.reason);
}

export function setUnreadable(
  db: InboxDb,
  conversation: ConversationRow,
  reason: RemoteUnreadableReason | null,
): boolean {
  if (conversation.unreadable === reason) return false;
  db.prepare("UPDATE conversations SET unreadable = ? WHERE id = ?").run(reason, conversation.id);
  return true;
}

export function noteMessageTime(db: InboxDb, conversationId: string, sentAt: number): void {
  statement(
    db,
    `UPDATE conversations SET last_message_at = :sentAt
    WHERE id = :conversationId AND (last_message_at IS NULL OR last_message_at < :sentAt)`,
  ).run({ conversationId, sentAt });
}

export function findConversation(db: InboxDb, id: string): ConversationRow | null {
  const row = statement(db, "SELECT * FROM conversations WHERE id = ?").get(id);
  return (row as ConversationRow | undefined) ?? null;
}

export interface ConversationQuery {
  accountId?: string;
  query?: string;
  filter?: "followed" | "muted" | "unreadable";
  limit: number;
  offset: number;
}

const FILTERS = {
  followed: "c.mode = 'followed'",
  muted: "c.mode = 'muted'",
  unreadable: "c.unreadable IS NOT NULL",
} as const;

export function listConversations(
  db: InboxDb,
  query: ConversationQuery,
): { items: InboxConversation[]; total: number } {
  const where = [
    query.accountId === undefined ? null : "c.account_id = :accountId",
    query.filter ? FILTERS[query.filter] : null,
    // 几个词都要出现在名称里。
    `NOT EXISTS (SELECT 1 FROM json_each(:terms) t WHERE instr(c.title_search, t.value) = 0)`,
  ]
    .filter((condition) => condition !== null)
    .join(" AND ");
  const params = {
    terms: JSON.stringify(searchTerms(query.query)),
    ...(query.accountId === undefined ? {} : { accountId: query.accountId }),
  };
  const { total } = db
    .prepare(`SELECT COUNT(*) AS total FROM conversations c WHERE ${where}`)
    .get(params) as { total: number };
  const rows = db
    .prepare(
      `${SELECT_REFS} WHERE ${where}
      ORDER BY c.last_message_at DESC NULLS LAST, c.title, c.id LIMIT :limit OFFSET :offset`,
    )
    .all({
      ...params,
      limit: query.limit,
      offset: query.offset,
    }) as unknown as ConversationRefRow[];
  return {
    total,
    items: rows.map((row) => ({
      ...toConversationRef(row),
      mode: row.mode,
      lastMessageAt: row.last_message_at,
      unreadable: row.unreadable,
    })),
  };
}

/** 已经从本机删掉的不在结果里。 */
export function conversationRefs(
  db: InboxDb,
  ids: readonly string[],
): Map<string, InboxConversationRef> {
  const rows = db
    .prepare(`${SELECT_REFS} WHERE c.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as unknown as ConversationRefRow[];
  return new Map(rows.map((row) => [row.id, toConversationRef(row)]));
}

/**
 * 改处理方式。开始关注时从今天零点起写摘要，之前没有关注的那段不补。
 * 不再处理时，里面没处理完的事项一起收起来。返回 false 表示没有变化。
 */
export function setConversationMode(
  db: InboxDb,
  id: string,
  mode: InboxConversationMode,
  now: number,
): boolean {
  const row = findConversation(db, id);
  if (!row) throw new InboxError("not-found");
  if (row.mode === mode) return false;
  db.prepare("UPDATE conversations SET mode = ? WHERE id = ?").run(mode, id);
  if (mode === "followed")
    db.prepare("UPDATE conversations SET digest_through = ? WHERE id = ?").run(
      new Date(now).setHours(0, 0, 0, 0),
      id,
    );
  if (mode === "muted")
    db.prepare(
      `UPDATE items SET status = 'ignored', snoozed_until = NULL, updated_at = ?
      WHERE conversation_id = ? AND status IN ('open', 'snoozed')`,
    ).run(now, id);
  return true;
}

export interface ConversationRefRow extends ConversationRow {
  connector_id: string;
}

const SELECT_REFS = `SELECT c.*, a.connector_id
  FROM conversations c JOIN accounts a ON a.id = c.account_id`;

export function toConversationRef(
  row: Pick<ConversationRefRow, "id" | "account_id" | "connector_id" | "title" | "kind" | "url">,
): InboxConversationRef {
  return {
    id: row.id,
    accountId: row.account_id,
    connectorId: row.connector_id,
    title: row.title,
    kind: row.kind,
    url: row.url,
  };
}

function findRemoteConversation(
  db: InboxDb,
  accountId: string,
  remoteId: string,
): ConversationRow | null {
  const row = statement(
    db,
    "SELECT * FROM conversations WHERE account_id = ? AND remote_id = ?",
  ).get(accountId, remoteId);
  return (row as ConversationRow | undefined) ?? null;
}

/** 链接会显示在界面上让用户点，只留 https。 */
function isHttpsUrl(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}
