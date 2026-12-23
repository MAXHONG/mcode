import {
  type ConnectorSendRefusal,
  hasBlanks,
  INBOX_LIMITS,
  InboxError,
  type InboxSendInput,
} from "@mcode/shared";
import type { MessagingAccountRef } from "#src/connectors/messages.js";
import { type ConversationRow, findConversation } from "./conversationStore.js";
import { type InboxDb, statement } from "./database.js";
import { findDraft } from "./draftStore.js";
import { type ItemRow, requireItem, scopeOf } from "./itemStore.js";
import { ISSUE, type JsonReader } from "./jsonColumns.js";
import { getMessage } from "./messageStore.js";
import { insertSend, latestReply, resendKey, type SendRow } from "./sendStore.js";

interface ReplyTarget {
  account: MessagingAccountRef;
  conversation: ConversationRow;
  threadId: string | null;
  /** 群里引用对方的那条，别人才知道在回什么；单聊不引用。 */
  replyTo: string | null;
}

/** 逐项核对确认框里的内容，全部一致才登记为“正在发送”。 */
export function admitReply(
  db: InboxDb,
  input: InboxSendInput,
  { connector, json, now }: { connector: string; json: JsonReader; now: number },
): { row: SendRow; target: ReplyTarget } {
  const item = requireItem(db, input.itemId);
  const conversation = findConversation(db, item.conversation_id)!;
  const previous = latestReply(db, item.id);
  // 上一条还不知道有没有发出，先由用户核对，否则可能发两遍。
  if (previous?.status === "unknown") throw new InboxError("conflict");
  const draft = findDraft(db, item.id);
  if (
    draft?.id !== input.draftId ||
    draft.revision !== input.draftRevision ||
    draft.text !== input.text ||
    draft.status === "writing"
  )
    throw new InboxError("draft-changed");
  if (input.text.trim() === "") throw new InboxError("text-empty");
  if (input.text.length > INBOX_LIMITS.maxSendChars) throw new InboxError("text-too-long");
  if (hasBlanks(input.text)) throw new InboxError("draft-has-blanks");
  requireSeen(db, input);
  return {
    target: {
      account: { connector, accountId: conversation.account_id },
      conversation,
      threadId: item.thread_id,
      // 上次就是因为要引用的那条没有了才没发出去，再引用还是发不出去。
      replyTo:
        conversation.kind === "group" && !quoteGone(previous, json)
          ? quotedMessage(db, item)
          : null,
    },
    row: insertSend(
      db,
      {
        request_id: input.requestId,
        kind: "reply",
        account_id: conversation.account_id,
        conversation_id: conversation.id,
        item_id: item.id,
        draft_id: draft.id,
        last_message_id: item.last_message_id,
        text: draft.text,
        idempotency_key: resendKey(previous, draft.text),
      },
      now,
    ),
  };
}

/**
 * 对话还是用户在确认框里看到的那样：没有人又说了和这件事有关的话，对方也没有改掉或撤回之前的。
 * 登记时核对一次，到平台读过最新的之后再核对一次。
 */
export function requireSeen(
  db: InboxDb,
  seen: Pick<InboxSendInput, "itemId" | "lastMessageId" | "contentRevision">,
): void {
  const item = requireItem(db, seen.itemId);
  if (item.content_revision !== seen.contentRevision || hasNews(db, item, seen.lastMessageId))
    throw new InboxError("new-messages");
}

/**
 * 在用户看到的最后一条之后，本人或对方又说过话。群里和这件事无关的聊天不算，否则热闹的群
 * 永远发不出去；从平台读来的最新几条还没有归进事项，所以按发送人和 @ 来认。
 */
function hasNews(db: InboxDb, item: ItemRow, lastMessageId: string): boolean {
  const last = getMessage(db, lastMessageId);
  if (last?.conversation_id !== item.conversation_id) return true;
  const news = statement(
    db,
    `SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.conversation_id = :conversationId AND (m.thread_id IS :threadId OR m.item_id = :itemId)
        AND m.sent_at < :until
        AND (m.sent_at > :sentAt OR (m.sent_at = :sentAt AND m.rowid > :rowId))
        AND (c.kind = 'direct' OR m.mine = 1 OR m.mentions_me = 1 OR m.mentions_all = 1
          OR m.sender_id IN (SELECT sender_id FROM messages WHERE item_id = :itemId))
      LIMIT 1`,
  ).get({
    conversationId: item.conversation_id,
    threadId: item.thread_id,
    itemId: item.id,
    until: scopeOf(db, item).until ?? Number.MAX_SAFE_INTEGER,
    sentAt: last.sent_at,
    rowId: last.row_id,
  });
  return news !== undefined;
}

function quoteGone(previous: SendRow | null, json: JsonReader): boolean {
  const gone: ConnectorSendRefusal = "quote-gone";
  const issue = previous && json.read(ISSUE, previous.issue, previous.request_id);
  return issue?.connector?.code === "message-refused" && issue.connector.detail === gone;
}

/** 群里引用最近一条 @ 本人的；没有时引用最后一条。撤回了的不能引用。 */
function quotedMessage(db: InboxDb, item: ItemRow): string | null {
  const row = db
    .prepare(
      `SELECT remote_id FROM messages WHERE item_id = ? AND recalled = 0
      ORDER BY mentions_me DESC, sent_at DESC, rowid DESC LIMIT 1`,
    )
    .get(item.id) as { remote_id: string } | undefined;
  return row?.remote_id ?? null;
}
