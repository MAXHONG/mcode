import type {
  InboxCategory,
  InboxDraft,
  InboxItemSummary,
  InboxListInput,
  InboxMessage,
  InboxOverview,
} from "@mcode/shared";
import { type ConversationRefRow, toConversationRef } from "./conversationStore.js";
import type { InboxDb } from "./database.js";
import { effectiveStatus, type ItemRow } from "./itemStore.js";
import { ATTACHMENTS, type JsonReader, TODOS } from "./jsonColumns.js";
import { clip, searchTerms } from "./searchText.js";
import { latestReply, toSend } from "./sendStore.js";

const PREVIEW_CHARS = 200;

/** 稍后处理到了时间的按待处理算；查询时判断，不需要定时器。 */
const OPEN = "(i.status = 'open' OR (i.status = 'snoozed' AND i.snoozed_until <= :now))";
const VIEWS: Record<InboxListInput["view"], { where: string; order: string }> = {
  open: {
    where: OPEN,
    // 到时间重新出现的按到的时间排，不能沉到几天前的位置。
    order: "CASE i.status WHEN 'snoozed' THEN i.snoozed_until ELSE i.last_message_at END DESC",
  },
  snoozed: {
    where: "i.status = 'snoozed' AND i.snoozed_until > :now",
    order: "i.snoozed_until",
  },
  finished: {
    where: "i.status IN ('replied', 'done', 'ignored')",
    order: "i.last_message_at DESC",
  },
};

interface SummaryRow extends ItemRow {
  account_id: string;
  connector_id: string;
  title: string;
  conversation_kind: ConversationRefRow["kind"];
  url: string | null;
  preview_sender: string | null;
  preview_text: string | null;
  preview_attachments: string | null;
  preview_kind: InboxMessage["kind"] | null;
  preview_recalled: number | null;
  draft_status: InboxDraft["status"] | null;
}

const SELECT_SUMMARY = `SELECT i.*, c.account_id, a.connector_id, c.title,
    c.kind AS conversation_kind, c.url, m.sender_name AS preview_sender,
    substr(m.text, 1, ${PREVIEW_CHARS}) AS preview_text,
    m.attachments AS preview_attachments, m.kind AS preview_kind,
    m.recalled AS preview_recalled, d.status AS draft_status
  FROM items i
    JOIN conversations c ON c.id = i.conversation_id
    JOIN accounts a ON a.id = c.account_id
    LEFT JOIN messages m ON m.id = i.last_message_id
    LEFT JOIN drafts d ON d.item_id = i.id`;

export function listItems(
  db: InboxDb,
  query: InboxListInput & { limit: number; offset: number },
  json: JsonReader,
  now: number,
): { items: InboxItemSummary[]; total: number } {
  const view = VIEWS[query.view];
  const conditions = [view.where];
  const params: Record<string, string | number> = {};
  if (query.view !== "finished") params["now"] = now;
  if (query.category) {
    conditions.push("i.category = :category");
    params["category"] = query.category;
  }
  if (query.accountId) {
    conditions.push("c.account_id = :accountId");
    params["accountId"] = query.accountId;
  }
  searchTerms(query.query).forEach((term, index) => {
    // 每个词出现在会话名、摘要或任意一条消息里都行。
    conditions.push(`(instr(c.title_search, :term${index}) OR instr(i.summary_search, :term${index})
      OR i.id IN (SELECT item_id FROM messages WHERE instr(search_text, :term${index})))`);
    params[`term${index}`] = term;
  });
  const where = conditions.join(" AND ");
  const { total } = db
    .prepare(
      `SELECT COUNT(*) AS total FROM items i JOIN conversations c ON c.id = i.conversation_id
      WHERE ${where}`,
    )
    .get(params) as { total: number };
  const rows = db
    .prepare(
      `${SELECT_SUMMARY} WHERE ${where} ORDER BY ${view.order}, i.id LIMIT :limit OFFSET :offset`,
    )
    .all({ ...params, limit: query.limit, offset: query.offset }) as unknown as SummaryRow[];
  return { total, items: rows.map((row) => toSummary(db, row, json, now)) };
}

export function readSummary(
  db: InboxDb,
  itemId: string,
  json: JsonReader,
  now: number,
): InboxItemSummary | null {
  const row = db.prepare(`${SELECT_SUMMARY} WHERE i.id = ?`).get(itemId) as SummaryRow | undefined;
  return row ? toSummary(db, row, json, now) : null;
}

export function countItems(db: InboxDb, now: number): InboxOverview["counts"] {
  const rows = db
    .prepare(
      `SELECT i.category, COUNT(*) AS count, SUM(i.seen_at IS NULL) AS unseen
      FROM items i WHERE ${OPEN} GROUP BY i.category`,
    )
    .all({ now }) as unknown as Array<{ category: InboxCategory; count: number; unseen: number }>;
  const { snoozed } = db
    .prepare(`SELECT COUNT(*) AS snoozed FROM items i WHERE ${VIEWS.snoozed.where}`)
    .get({ now }) as { snoozed: number };
  const counts = { attention: 0, reply: 0, action: 0, info: 0, other: 0, snoozed };
  for (const { category, count, unseen } of rows) {
    counts[category] = count;
    if (category === "reply" || category === "action") counts.attention += unseen;
  }
  return counts;
}

function toSummary(db: InboxDb, row: SummaryRow, json: JsonReader, now: number): InboxItemSummary {
  const status = effectiveStatus(row, now);
  const send = latestReply(db, row.id);
  const [attachment] = json.read(ATTACHMENTS, row.preview_attachments, row.id);
  return {
    id: row.id,
    conversation: toConversationRef({
      ...row,
      id: row.conversation_id,
      kind: row.conversation_kind,
    }),
    category: row.category,
    categoryEdited: row.category_edited === 1,
    status,
    snoozedUntil: row.snoozed_until,
    unread: status === "open" && row.seen_at === null,
    summary: row.summary,
    preview: {
      senderName: row.preview_sender,
      text: clip(row.preview_text ?? "", PREVIEW_CHARS).trim() || (attachment?.name ?? ""),
      kind: row.preview_kind ?? "other",
      recalled: row.preview_recalled === 1,
    },
    todos: json.read(TODOS, row.todos, row.id),
    messageCount: row.message_count,
    lastMessageAt: row.last_message_at,
    triage: row.triage,
    draft: row.draft_status ?? "none",
    send: send && toSend(send, json, now),
  };
}
