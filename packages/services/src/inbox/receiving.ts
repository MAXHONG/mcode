import type { InboxSettings } from "@mcode/shared";
import type {
  MessagingAccountRef,
  RemoteMessage,
  RemoteMessageBatch,
  RemoteMessageNow,
} from "#src/connectors/messages.js";
import {
  type ConversationRow,
  conversationOf,
  ensureAccount,
  markUnreadable,
  noteMessageTime,
  setUnreadable,
} from "./conversationStore.js";
import type { InboxDb } from "./database.js";
import type { ArrivedMessage, InboxHooks } from "./hooks.js";
import {
  fileMessage,
  findItem,
  markReplied,
  markSeen,
  noteContentChanged,
  settleAnswered,
} from "./itemStore.js";
import { requestTriage } from "./itemTriage.js";
import {
  findRemoteMessage,
  type MessageRow,
  recallMessage,
  type SavedMessage,
  saveMessage,
} from "./messageStore.js";
import { forgetMessage } from "./recalls.js";
import { matchSend } from "./sendStore.js";
import { readSettings } from "./settingsStore.js";

const DAY_MS = 24 * 60 * 60_000;

interface ReceiveOptions {
  hooks: InboxHooks;
  now: number;
}

/** 超过保留期的不存，否则每天清理时又要删一遍。 */
export function retentionStart(settings: InboxSettings, now: number): number {
  return now - settings.retentionDays * DAY_MS;
}

/** 收下一批消息。整批在一个写事务里，重复收到没有副作用。 */
export function receiveBatch(
  db: InboxDb,
  account: MessagingAccountRef,
  batch: RemoteMessageBatch,
  { hooks, now }: ReceiveOptions,
): { changed: boolean; arrived: ArrivedMessage[] } {
  ensureAccount(db, account, now);
  let changed = false;
  for (const gap of batch.gaps) if (markUnreadable(db, account.accountId, gap)) changed = true;

  const unread = new Set(batch.gaps.map((gap) => gap.conversationId));
  const oldest = retentionStart(readSettings(db), now);
  const conversations = new Map<string, ConversationRow>();
  const items = new Set<string>();
  const arrived: ArrivedMessage[] = [];
  // 平台可能先给新的再给旧的；从早到晚处理，事项才分得对。
  for (const message of batch.messages.toSorted((a, b) => a.sentAt - b.sentAt)) {
    if (message.sentAt < oldest) continue;
    let conversation = conversations.get(message.conversationId);
    if (!conversation) {
      conversation = conversationOf(db, account.accountId, message);
      conversations.set(message.conversationId, conversation);
    }
    if (message.recalled) forget(db, conversation, message.id, items, now);
    const saved = saveMessage(db, conversation.id, message, "poll");
    if (
      conversation.unreadable &&
      message.kind !== "encrypted" &&
      !unread.has(message.conversationId)
    ) {
      setUnreadable(db, conversation, null);
      conversation.unreadable = null;
      changed = true;
    }
    if (saved.change === "none") continue;
    changed = true;
    const itemId = follow(db, conversation, saved, message, now);
    if (itemId && saved.change !== "read") items.add(itemId);
    if (saved.change === "arrived")
      arrived.push(toArrived(conversation, saved.row, itemId, message.mentionedDirectly === true));
  }
  for (const itemId of items) requestTriage(db, itemId, hooks, now);
  return { changed, arrived };
}

/** 重新核对过的消息。平台没有返回的不算撤回；返回了没有问的不理会。 */
export function applyRefresh(
  db: InboxDb,
  conversation: ConversationRow,
  asked: readonly MessageRow[],
  results: readonly RemoteMessageNow[],
  { hooks, now }: ReceiveOptions,
): boolean {
  const known = new Set(asked.map((row) => row.remote_id));
  const items = new Set<string>();
  const changes: SavedMessage[] = [];
  for (const result of results) {
    if (!known.has(result.messageId)) continue;
    if (!result.recalled) {
      if (result.message.id === result.messageId)
        changes.push(saveMessage(db, conversation.id, result.message, "refresh"));
      continue;
    }
    const row = findRemoteMessage(db, conversation.id, result.messageId);
    if (!row || row.recalled === 1) continue;
    forget(db, conversation, result.messageId, items, now);
    recallMessage(db, row, now);
    changes.push({ row, change: "recalled" });
  }
  return followChanges(db, conversation, changes, items, { hooks, now });
}

/** 翻看历史时读来的，只作为之前的对话显示，不产生事项。返回有没有新内容。 */
export function addHistory(
  db: InboxDb,
  conversation: ConversationRow,
  messages: readonly RemoteMessage[],
  { hooks, now }: ReceiveOptions,
): boolean {
  const oldest = retentionStart(readSettings(db), now);
  const items = new Set<string>();
  const saved = messages
    .filter((message) => message.sentAt >= oldest)
    .map((message) => {
      if (message.recalled) forget(db, conversation, message.id, items, now);
      return saveMessage(db, conversation.id, message, "history");
    });
  const known = saved.filter(({ change }) => change !== "arrived");
  const changed = followChanges(db, conversation, known, items, { hooks, now });
  return changed || known.length < saved.length;
}

/** 平台说撤回了、本机还留着正文的：先清掉用过它的地方。要重新整理的事项加进 items。 */
function forget(
  db: InboxDb,
  conversation: ConversationRow,
  remoteId: string,
  items: Set<string>,
  now: number,
): void {
  const known = findRemoteMessage(db, conversation.id, remoteId);
  if (known?.recalled === 0) for (const id of forgetMessage(db, known, now)) items.add(id);
}

function followChanges(
  db: InboxDb,
  conversation: ConversationRow,
  saved: readonly SavedMessage[],
  items: Set<string>,
  { hooks, now }: ReceiveOptions,
): boolean {
  const changes = saved.filter(({ change }) => change !== "none");
  for (const change of changes) {
    const itemId = follow(db, conversation, change, null, now);
    if (itemId && change.change !== "read") items.add(itemId);
  }
  for (const itemId of items) requestTriage(db, itemId, hooks, now);
  return changes.length > 0;
}

/** 消息存好之后，事项和发送记录跟着变。返回它所在的事项。 */
function follow(
  db: InboxDb,
  conversation: ConversationRow,
  { row, change }: SavedMessage,
  message: RemoteMessage | null,
  now: number,
): string | null {
  switch (change) {
    case "arrived":
      noteMessageTime(db, conversation.id, row.sent_at);
      if (row.mine === 0) return fileMessage(db, conversation, row, now);
      if (matchSend(db, row, now) !== "auto-reply") {
        settleAnswered(db, row, now);
        settleQuoted(db, row, message?.quote?.messageId ?? null, now);
      }
      return null;
    case "edited":
      // 编辑时才 @ 了本人的，这时开始和本人有关。
      if (!row.item_id)
        return row.from_history === 0 ? fileMessage(db, conversation, row, now) : null;
      noteContentChanged(db, row.item_id, false, now);
      return row.item_id;
    case "read":
      if (row.item_id && findItem(db, row.item_id)?.last_message_id === row.id)
        markSeen(db, row.item_id, now);
      return row.item_id;
    // 撤回的在删正文之前已经处理过，见 forget。
    case "recalled":
    case "none":
      return row.item_id;
  }
}

/** 本人引用某条消息回复时，新消息可能在另一个话题里，被引用的那个事项也算回复了。 */
function settleQuoted(
  db: InboxDb,
  message: MessageRow,
  quotedId: string | null,
  now: number,
): void {
  const quoted = quotedId ? findRemoteMessage(db, message.conversation_id, quotedId) : null;
  const item = quoted?.item_id ? findItem(db, quoted.item_id) : null;
  if (item && item.last_message_at <= message.sent_at)
    markReplied(db, item.id, item.last_message_id, now);
}

function toArrived(
  conversation: ConversationRow,
  row: MessageRow,
  itemId: string | null,
  mentionedDirectly: boolean,
): ArrivedMessage {
  return {
    id: row.id,
    itemId,
    conversationId: conversation.id,
    conversationKind: conversation.kind,
    mode: conversation.mode,
    senderKind: row.sender_kind,
    mine: row.mine === 1,
    mentionedDirectly,
    sentAt: row.sent_at,
    kind: row.kind,
    text: row.text,
    recalled: row.recalled === 1,
  };
}
