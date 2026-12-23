import { randomUUID } from "node:crypto";
import {
  INBOX_LIMITS,
  type InboxAutoReplyDraft,
  type InboxAutoReplyRule,
  InboxError,
  type InboxIssue,
} from "@mcode/shared";
import { CONDITIONS, isFresh, matchesRule } from "./autoReplyConditions.js";
import { conversationRefs, findConversation } from "./conversationStore.js";
import { type InboxDb, statement } from "./database.js";
import { ISSUE, type JsonReader } from "./jsonColumns.js";
import { isKnownAgent } from "./knownAgents.js";
import { getMessage, type MessageRow } from "./messageStore.js";
import { expireSends } from "./sendStore.js";

const HOUR_MS = 60 * 60_000;
/** 一个账号一小时最多自动回复这么多次；再多就是规则写错了，或在和别的机器人互相回复。 */
const MAX_REPLIES_PER_HOUR = 20;
/** 本人刚在这个会话里说过话，说明正看着，不用替他回。 */
const PRESENT_MS = 2 * 60_000;

/** updated_at 就是用户确认时核对的版本，同一毫秒里改两次也要不一样。 */
const REVISED = "MAX(:now, updated_at + 1)";

/** 界面按这两个原因另外写说明。 */
const TOO_MANY: InboxIssue = { code: "daily-limit" };
const UNCERTAIN: InboxIssue = { code: "send-unavailable" };

interface RuleRow {
  id: string;
  account_id: string;
  name: string;
  conditions: string;
  text: string;
  interval_hours: number;
  enabled_at: number | null;
  stopped: string | null;
  sent_count: number;
  last_sent_at: number | null;
  updated_at: number;
}

export function findRule(db: InboxDb, id: string): RuleRow {
  const row = db.prepare("SELECT * FROM rules WHERE id = ?").get(id) as RuleRow | undefined;
  if (!row) throw new InboxError("not-found");
  return row;
}

/** 早建的在前，命中几条时也按这个先后。 */
export function listRules(db: InboxDb, json: JsonReader): InboxAutoReplyRule[] {
  const rows = db
    .prepare("SELECT * FROM rules ORDER BY created_at, rowid")
    .all() as unknown as RuleRow[];
  const uncertain = uncertainReplies(db);
  return rows.map((row) => {
    const conditions = json.read(CONDITIONS, row.conditions, row.id);
    const { scope } = conditions;
    const chosen = scope.kind === "conversations" ? scope.conversationIds : [];
    return {
      ...conditions,
      id: row.id,
      name: row.name,
      accountId: row.account_id,
      text: row.text,
      intervalHours: row.interval_hours,
      enabled: row.enabled_at !== null,
      stopped: json.read(ISSUE, row.stopped, row.id),
      uncertain: uncertain.get(row.id) ?? null,
      conversations: [...conversationRefs(db, chosen).values()],
      sentCount: row.sent_count,
      lastSentAt: row.last_sent_at,
      updatedAt: row.updated_at,
    };
  });
}

/** 每条规则最近一次不知道有没有发出的回复，用户要知道去哪个会话里核对。 */
function uncertainReplies(db: InboxDb): Map<string, InboxAutoReplyRule["uncertain"]> {
  const rows = db
    .prepare(
      `SELECT r.rule_id, r.conversation_id, s.item_id, r.sent_at
      FROM auto_replies r JOIN sends s ON s.request_id = r.request_id
      WHERE r.rule_id IS NOT NULL AND s.status = 'unknown' ORDER BY r.rowid`,
    )
    .all() as unknown as Array<{
    rule_id: string;
    conversation_id: string;
    item_id: string;
    sent_at: number;
  }>;
  const refs = conversationRefs(
    db,
    rows.map((row) => row.conversation_id),
  );
  return new Map(
    rows.map((row) => [
      row.rule_id,
      {
        conversation: refs.get(row.conversation_id)!,
        itemId: row.item_id,
        sentAt: row.sent_at,
      },
    ]),
  );
}

/** 新建或修改。修改后不再是用户确认过的内容，先关掉，等他重新开启。 */
export function saveRule(
  db: InboxDb,
  ruleId: string | null,
  rule: InboxAutoReplyDraft,
  now: number,
): void {
  const { scope, schedule, keywords } = rule;
  if (scope.kind === "conversations") {
    const known = conversationRefs(db, scope.conversationIds);
    if (scope.conversationIds.some((id) => known.get(id)?.accountId !== rule.accountId))
      throw new InboxError("not-found");
  }
  const columns = {
    accountId: rule.accountId,
    name: rule.name,
    conditions: JSON.stringify({ scope, schedule, keywords }),
    text: rule.text,
    intervalHours: rule.intervalHours,
    now,
  };
  if (ruleId !== null) {
    const { id } = findRule(db, ruleId);
    db.prepare(
      `UPDATE rules SET account_id = :accountId, name = :name, conditions = :conditions,
        text = :text, interval_hours = :intervalHours, enabled_at = NULL, updated_at = ${REVISED}
      WHERE id = :id`,
    ).run({ ...columns, id });
    return;
  }
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM rules").get() as { count: number };
  if (count >= INBOX_LIMITS.maxAutoReplyRules) throw new InboxError("conflict");
  db.prepare(
    `INSERT INTO rules
      (id, account_id, name, conditions, text, interval_hours, created_at, updated_at)
    VALUES (:id, :accountId, :name, :conditions, :text, :intervalHours, :now, :now)`,
  ).run({ ...columns, id: randomUUID() });
}

/** 用户确认时看到的内容变了就要重新确认；被系统停用也算变了，他要先看到原因。 */
export function enableRule(db: InboxDb, ruleId: string, revision: number, now: number): void {
  const rule = findRule(db, ruleId);
  if (rule.updated_at !== revision) throw new InboxError("conflict");
  if (rule.enabled_at !== null) return;
  db.prepare("UPDATE rules SET enabled_at = ?, stopped = NULL WHERE id = ?").run(now, ruleId);
}

export function disableRule(db: InboxDb, ruleId: string): void {
  findRule(db, ruleId);
  db.prepare("UPDATE rules SET enabled_at = NULL WHERE id = ?").run(ruleId);
}

export function removeRule(db: InboxDb, ruleId: string): void {
  findRule(db, ruleId);
  db.prepare("DELETE FROM rules WHERE id = ?").run(ruleId);
}

/** 有开启的规则的账号。 */
export function accountsWithRules(db: InboxDb): Set<string> {
  const rows = statement(
    db,
    "SELECT DISTINCT account_id FROM rules WHERE enabled_at IS NOT NULL",
  ).all() as Array<{ account_id: string }>;
  return new Set(rows.map((row) => row.account_id));
}

export function stopAccountRules(
  db: InboxDb,
  accountId: string,
  issue: InboxIssue,
  now: number,
): boolean {
  const stopped = db
    .prepare(
      `UPDATE rules SET enabled_at = NULL, stopped = :issue, updated_at = ${REVISED}
      WHERE account_id = :accountId AND enabled_at IS NOT NULL`,
    )
    .run({ accountId, issue: JSON.stringify(issue), now });
  return stopped.changes > 0;
}

/**
 * 这次开启之后，有一次不知道发出去没有：停用那条规则，由用户核对。发送中断、程序退出留下的
 * 也从这里看出来，所以每次要用到规则之前都来一遍，不只在发送失败时。
 */
export function stopUncertainRules(db: InboxDb, now: number): boolean {
  expireSends(db, now);
  const stopped = statement(
    db,
    `UPDATE rules SET enabled_at = NULL, stopped = :issue, updated_at = ${REVISED}
      WHERE enabled_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM auto_replies r JOIN sends s ON s.request_id = r.request_id
        WHERE r.rule_id = rules.id AND r.rule_enabled_at = rules.enabled_at
          AND s.status = 'unknown')`,
  ).run({ issue: JSON.stringify(UNCERTAIN), now });
  return stopped.changes > 0;
}

export interface ReplyPlan {
  ruleId: string;
  revision: number;
  /** 这一次开启的时间，用来认出是哪一次开启期间发的。 */
  enabledAt: number;
  ruleName: string;
  text: string;
  conversationId: string;
  itemId: string;
  threadId: string | null;
  /** 群里引用对方那条，别人才知道在回什么；单聊不引用。 */
  replyTo: string | null;
  /** 平台上的会话和消息编号，在哪台电脑上看都一样。 */
  source: { conversationId: string; messageId: string };
}

/**
 * 现在该不该自动回复这条消息，用哪条规则。发送之前在登记发送的同一个事务里再判断一次：
 * 期间本人可能回复了、规则可能关掉了，另一个进程也可能正在回同一条。
 */
export function planReply(
  db: InboxDb,
  accountId: string,
  messageId: string,
  { json, now }: { json: JsonReader; now: number },
): { plan: ReplyPlan | null; stopped: boolean } {
  const stopped = stopUncertainRules(db, now);
  const message = getMessage(db, messageId);
  const conversation = message && findConversation(db, message.conversation_id);
  const skip = { plan: null, stopped };
  if (!message?.item_id || !conversation || message.recalled === 1) return skip;
  if (!isFresh(message.sent_at, now) || isKnownAgent(db, message)) return skip;
  const target = {
    conversationId: conversation.id,
    conversationKind: conversation.kind,
    text: message.text,
  };
  // 只用命中的第一条。它还在间隔里时就不回，不换下一条。
  const rule = enabledRules(db, accountId).find((row) =>
    matchesRule(json.read(CONDITIONS, row.conditions, row.id), target, now),
  );
  if (!rule || alreadyReplied(db, rule, message, now) || isPresent(db, message)) return skip;
  if (repliesInLastHour(db, accountId, now) >= MAX_REPLIES_PER_HOUR)
    return { plan: null, stopped: stopAccountRules(db, accountId, TOO_MANY, now) };
  return {
    stopped,
    plan: {
      ruleId: rule.id,
      revision: rule.updated_at,
      enabledAt: rule.enabled_at,
      ruleName: rule.name,
      text: rule.text,
      conversationId: conversation.id,
      itemId: message.item_id,
      threadId: message.thread_id,
      replyTo: conversation.kind === "group" ? message.remote_id : null,
      source: { conversationId: conversation.remote_id, messageId: message.remote_id },
    },
  };
}

/** 和“正在发送”写在同一个事务里。message_id 是主键，同一条消息怎么都不会回两次。 */
export function recordReply(
  db: InboxDb,
  reply: { plan: ReplyPlan; messageId: string; requestId: string },
  now: number,
): void {
  db.prepare(
    `INSERT INTO auto_replies
      (message_id, rule_id, rule_name, conversation_id, request_id, rule_enabled_at, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    reply.messageId,
    reply.plan.ruleId,
    reply.plan.ruleName,
    reply.plan.conversationId,
    reply.requestId,
    reply.plan.enabledAt,
    now,
  );
}

export function noteReplySent(db: InboxDb, ruleId: string, now: number): void {
  db.prepare("UPDATE rules SET sent_count = sent_count + 1, last_sent_at = ? WHERE id = ?").run(
    now,
    ruleId,
  );
}

/** 这些消息里，自动回复的是哪条规则发的。规则后来改名或删掉了，仍然是当时的名称。 */
export function autoReplyRuleNames(
  db: InboxDb,
  messages: readonly MessageRow[],
): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.sent_here !== "auto-reply") continue;
    const row = statement(
      db,
      `SELECT r.rule_name AS name FROM auto_replies r JOIN sends s ON s.request_id = r.request_id
        WHERE r.conversation_id = ? AND s.remote_message_id = ?`,
    ).get(message.conversation_id, message.remote_id) as { name: string } | undefined;
    if (row) names.set(message.id, row.name);
  }
  return names;
}

type EnabledRule = RuleRow & { enabled_at: number };

function enabledRules(db: InboxDb, accountId: string): EnabledRule[] {
  return statement(
    db,
    `SELECT * FROM rules WHERE account_id = ? AND enabled_at IS NOT NULL
      ORDER BY created_at, rowid`,
  ).all(accountId) as unknown as EnabledRule[];
}

/** 这条消息回过了，或这条规则刚在这个会话里回过。确定没有发出去的那次不占间隔。 */
function alreadyReplied(db: InboxDb, rule: RuleRow, message: MessageRow, now: number): boolean {
  const found = statement(
    db,
    `SELECT 1 FROM auto_replies r LEFT JOIN sends s ON s.request_id = r.request_id
      WHERE r.message_id = :messageId OR (r.conversation_id = :conversationId
        AND r.rule_id = :ruleId AND ABS(:now - r.sent_at) < :interval
        AND s.status IS NOT 'failed')`,
  ).get({
    messageId: message.id,
    conversationId: message.conversation_id,
    ruleId: rule.id,
    interval: rule.interval_hours * HOUR_MS,
    now,
  });
  return found !== undefined;
}

/**
 * 本人在这条消息之后，或之前两分钟内，在这个会话里说过话。两边都是平台的时间；
 * 另外，正从 Mcode 发出去、平台那份还没收到的也算。
 */
function isPresent(db: InboxDb, message: MessageRow): boolean {
  const spoke = statement(
    db,
    `SELECT 1 FROM messages WHERE conversation_id = :conversationId AND sent_at >= :since
        AND mine = 1 AND kind <> 'system' AND sent_here IS NOT 'auto-reply'
      UNION ALL
      SELECT 1 FROM sends WHERE conversation_id = :conversationId AND started_at >= :since
        AND kind = 'reply' AND status <> 'failed' LIMIT 1`,
  ).get({ conversationId: message.conversation_id, since: message.sent_at - PRESENT_MS });
  return spoke !== undefined;
}

function repliesInLastHour(db: InboxDb, accountId: string, now: number): number {
  const { count } = statement(
    db,
    `SELECT COUNT(*) AS count FROM sends WHERE account_id = :accountId AND kind = 'auto-reply'
      AND ABS(:now - started_at) < ${HOUR_MS} AND status <> 'failed'`,
  ).get({ accountId, now }) as { count: number };
  return count;
}
