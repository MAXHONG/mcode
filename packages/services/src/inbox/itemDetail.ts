import { INBOX_LIMITS, InboxError, type InboxItem } from "@mcode/shared";
import type { MessagingAccount } from "#src/connectors/messages.js";
import { sendingOf } from "./accountState.js";
import { autoReplyRuleNames } from "./autoReplyStore.js";
import type { InboxDb } from "./database.js";
import { findDraft, toDraft } from "./draftStore.js";
import { readSummary } from "./itemList.js";
import { requireItem, scopeOf } from "./itemStore.js";
import type { JsonReader } from "./jsonColumns.js";
import {
  getMessage,
  listMessages,
  type MessageRow,
  type MessageScope,
  toMessage,
} from "./messageStore.js";
import { retentionStart } from "./receiving.js";
import { readSettings } from "./settingsStore.js";

/** 从库里读出的一页对话，还没有换成界面的格式。 */
export interface DetailPage {
  itemId: string;
  accountId: string;
  scope: MessageScope;
  messages: MessageRow[];
  /** 已经显示到哪一条；这一页是空的时候就是上一页的第一条。 */
  oldest: MessageRow | null;
  /** 本机还存着更早的。 */
  hasEarlier: boolean;
  /** 更早的过了保留期，不再去平台读。 */
  keptSince: number;
}

export function readDetailPage(
  db: InboxDb,
  itemId: string,
  before: string | undefined,
  now: number,
): DetailPage {
  const item = requireItem(db, itemId);
  const cursor = before === undefined ? null : getMessage(db, before);
  if (before !== undefined && cursor?.conversation_id !== item.conversation_id)
    throw new InboxError("not-found");
  const scope = scopeOf(db, item);
  const rows = listMessages(db, scope, { before: cursor, limit: INBOX_LIMITS.pageSize + 1 });
  const { account_id: accountId } = db
    .prepare("SELECT account_id FROM conversations WHERE id = ?")
    .get(item.conversation_id) as { account_id: string };
  return {
    itemId,
    accountId,
    scope,
    messages: rows.slice(-INBOX_LIMITS.pageSize),
    oldest: rows[0] ?? cursor,
    hasEarlier: rows.length > INBOX_LIMITS.pageSize,
    keptSince: retentionStart(readSettings(db), now),
  };
}

export function toDetail(
  db: InboxDb,
  page: DetailPage,
  view: { account: MessagingAccount | null; hasEarlier: boolean; json: JsonReader; now: number },
): InboxItem {
  const item = requireItem(db, page.itemId);
  const draft = findDraft(db, item.id);
  const rules = autoReplyRuleNames(db, page.messages);
  return {
    ...readSummary(db, item.id, view.json, view.now)!,
    messages: page.messages.map((row) => {
      const autoReplyRule = rules.get(row.id);
      return { ...toMessage(row, view.json), ...(autoReplyRule ? { autoReplyRule } : {}) };
    }),
    hasEarlier: view.hasEarlier,
    firstMessageId: item.first_message_id,
    contentRevision: item.content_revision,
    draftDetail: draft && toDraft(draft, item, view.json),
    sending: sendingOf(view.account),
  };
}
