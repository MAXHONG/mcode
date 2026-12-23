import { randomUUID } from "node:crypto";
import {
  type AgentAnswerState,
  type AgentContact,
  type AgentQuestion,
  type AgentReply,
  InboxError,
  type InboxIssue,
  type InboxSend,
} from "@mcode/shared";
import type { RemoteAgent } from "#src/connectors/messages.js";
import { type AnswerProgress, type AnswerState, isFinished, judgeAnswer } from "./agentAnswer.js";
import { type InboxDb, statement } from "./database.js";
import { ISSUE, type JsonReader } from "./jsonColumns.js";
import { clip } from "./searchText.js";
import { findSend, resendKey, type SendRow, toSend } from "./sendStore.js";

/**
 * 正在查回复的进程每几秒更新一次 checking_at；这么久没有更新，说明它已经退出，
 * 界面不再显示“正在查”，用户可以再查一次。
 */
const CLAIM_STALE_MS = 45_000;
/** 回复没有公布上限，只防止异常的内容把库撑大。 */
const MAX_REPLY_CHARS = 100_000;
const MAX_REPLIES = 100;
/** 前面的还没答完就接着问的，隔这么久之内，迟到的回复可能落到这一个下面。 */
const LATE_REPLY_MS = 10 * 60_000;

export interface ContactRow {
  id: string;
  account_id: string;
  connector_id: string;
  agent_id: string;
  name: string;
  code: string | null;
  last_asked_at: number | null;
}

interface QuestionRow {
  id: string;
  contact_id: string;
  text: string;
  asked_at: number;
  replies_after: number;
  state: AnswerState;
  issue: string | null;
  checking_by: string | null;
  checking_at: number | null;
}

const SELECT_CONTACT = `SELECT c.*, a.connector_id
  FROM agent_contacts c JOIN accounts a ON a.id = c.account_id`;
const HELD = `checking_by IS NOT NULL AND ABS(:now - checking_at) < ${CLAIM_STALE_MS}`;

export function listContacts(db: InboxDb): AgentContact[] {
  const rows = db
    .prepare(`${SELECT_CONTACT} ORDER BY c.last_asked_at DESC NULLS LAST, c.added_at DESC, c.rowid`)
    .all() as unknown as ContactRow[];
  return rows.map(toContact);
}

export function requireContact(db: InboxDb, id: string): ContactRow {
  const row = db.prepare(`${SELECT_CONTACT} WHERE c.id = ?`).get(id) as ContactRow | undefined;
  if (!row) throw new InboxError("not-found");
  return row;
}

/** 这个账号已经添加过的，平台编号。 */
export function addedAgents(db: InboxDb, accountId: string): Set<string> {
  const rows = db
    .prepare("SELECT agent_id FROM agent_contacts WHERE account_id = ?")
    .all(accountId) as Array<{ agent_id: string }>;
  return new Set(rows.map((row) => row.agent_id));
}

/** 已经添加过的更新名称，问答记录还在。 */
export function saveContact(
  db: InboxDb,
  accountId: string,
  agent: RemoteAgent,
  now: number,
): AgentContact {
  const { id } = db
    .prepare(
      `INSERT INTO agent_contacts (id, account_id, agent_id, name, code, added_at)
      VALUES (:id, :accountId, :agentId, :name, :code, :now)
      ON CONFLICT (account_id, agent_id) DO UPDATE SET name = excluded.name, code = excluded.code
      RETURNING id`,
    )
    .get({
      id: randomUUID(),
      accountId,
      agentId: agent.id,
      name: agent.name,
      code: agent.code,
      now,
    }) as { id: string };
  return toContact(requireContact(db, id));
}

/** 问题的原文在发送记录里还有一份，一起删掉。正在发的那条也就不再发了。 */
export function deleteContact(db: InboxDb, contactId: string): void {
  requireContact(db, contactId);
  db.prepare(
    `DELETE FROM sends WHERE kind = 'agent'
      AND request_id IN (SELECT id FROM agent_questions WHERE contact_id = ?)`,
  ).run(contactId);
  db.prepare("DELETE FROM agent_contacts WHERE id = ?").run(contactId);
}

export function listQuestions(
  db: InboxDb,
  { contactId, limit, offset }: { contactId: string; limit: number; offset: number },
  json: JsonReader,
  now: number,
): { items: AgentQuestion[]; total: number } {
  requireContact(db, contactId);
  const { total } = db
    .prepare("SELECT COUNT(*) AS total FROM agent_questions WHERE contact_id = ?")
    .get(contactId) as { total: number };
  const rows = db
    .prepare(
      `SELECT * FROM agent_questions WHERE contact_id = ?
      ORDER BY rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(contactId, limit, offset) as unknown as QuestionRow[];
  return { total, items: rows.map((row) => toQuestion(db, row, json, now)) };
}

export function readQuestion(
  db: InboxDb,
  id: string,
  json: JsonReader,
  now: number,
): AgentQuestion | null {
  const row = findQuestion(db, id);
  return row && toQuestion(db, row, json, now);
}

/** 上一个还在发、不知道发出去没有，或还在等回复时，不能再问：回复会对错号。 */
export function requireIdle(db: InboxDb, contactId: string, now: number): void {
  const busy = db
    .prepare(
      `SELECT 1 FROM agent_questions q LEFT JOIN sends s ON s.request_id = q.id
      WHERE q.contact_id = :contactId
        AND (s.status IN ('sending', 'unknown') OR (s.status IS NOT 'failed' AND ${HELD}))`,
    )
    .get({ contactId, now });
  if (busy) throw new InboxError("busy");
}

/**
 * 和“正在发送”写在同一个事务里，返回这次发送的去重值。发出去之后由登记它的进程接着查回复。
 *
 * 上一个问题用户核对后说没有发出、现在原样再问的，万一其实发出去了，平台不会再发一遍；那时它可能
 * 已经答过了，所以回复也从上一次提问之前算起。
 */
export function insertQuestion(
  db: InboxDb,
  question: { id: string; contactId: string; text: string; repliesAfter: number; holder: string },
  now: number,
): string {
  const { holder, ...columns } = question;
  const previous = lastAsked(db, question.contactId);
  const key = resendKey(previous, question.text);
  if (previous?.uncertain === 1 && previous.idempotency_key === key)
    columns.repliesAfter = Math.min(columns.repliesAfter, previous.replies_after);
  db.prepare(
    `INSERT INTO agent_questions
      (id, contact_id, text, asked_at, replies_after, state, checking_by, checking_at)
    VALUES (:id, :contactId, :text, :now, :repliesAfter, 'waiting', :holder, :now)`,
  ).run({ ...columns, holder, now });
  db.prepare("UPDATE agent_contacts SET last_asked_at = ? WHERE id = ?").run(
    now,
    question.contactId,
  );
  return key;
}

function lastAsked(
  db: InboxDb,
  contactId: string,
): (SendRow & Pick<QuestionRow, "replies_after">) | null {
  const row = db
    .prepare(
      `SELECT s.*, q.replies_after FROM agent_questions q JOIN sends s ON s.request_id = q.id
      WHERE q.contact_id = ? ORDER BY q.rowid DESC LIMIT 1`,
    )
    .get(contactId);
  return (row as (SendRow & Pick<QuestionRow, "replies_after">) | undefined) ?? null;
}

/**
 * 开始再查一次。已经有进程在查时返回 false。同一个智能体的另一个问题还没答完时抛 busy。
 */
export function claimCheck(db: InboxDb, questionId: string, holder: string, now: number): boolean {
  const row = requireQuestion(db, questionId);
  const send = findSend(db, questionId);
  if (send && send.status !== "sent")
    throw new InboxError(send.status === "sending" ? "busy" : "conflict");
  if (isHeld(row, now)) return false;
  requireIdle(db, row.contact_id, now);
  db.prepare("UPDATE agent_questions SET checking_by = ?, checking_at = ? WHERE id = ?").run(
    holder,
    now,
    questionId,
  );
  return true;
}

export interface CheckTarget {
  agentId: string;
  account: { connector: string; accountId: string };
  askedAt: number;
  /** 只要这两个时间之间的回复，用平台的时钟；until 是下一个问题开始的地方，null 表示没有。 */
  after: number;
  until: number | null;
}

/**
 * 每查一次之前更新一次认领。返回 null 表示不用再查了：用户点了停止、关掉了这个功能、
 * 移除了它，或别的进程接手了。
 */
export function renewCheck(
  db: InboxDb,
  questionId: string,
  holder: string,
  now: number,
): CheckTarget | null {
  const renewed = db
    .prepare("UPDATE agent_questions SET checking_at = ? WHERE id = ? AND checking_by = ?")
    .run(now, questionId, holder);
  if (renewed.changes === 0) return null;
  const row = requireQuestion(db, questionId);
  const contact = requireContact(db, row.contact_id);
  const next = db
    .prepare(
      `SELECT q.replies_after AS after FROM agent_questions q
        LEFT JOIN sends s ON s.request_id = q.id
      WHERE q.contact_id = :contactId AND q.rowid > (
          SELECT rowid FROM agent_questions WHERE id = :questionId)
        AND s.status IS NOT 'failed' ORDER BY q.rowid LIMIT 1`,
    )
    .get({ contactId: row.contact_id, questionId }) as { after: number } | undefined;
  return {
    agentId: contact.agent_id,
    account: { connector: contact.connector_id, accountId: contact.account_id },
    askedAt: row.asked_at,
    after: row.replies_after,
    until: next?.after ?? null,
  };
}

/** 查完了、停下了或没发出去。holder 不为 null 时只放开自己认领的。 */
export function releaseCheck(db: InboxDb, questionId: string, holder: string | null): boolean {
  const released = db
    .prepare(
      `UPDATE agent_questions SET checking_by = NULL, checking_at = NULL
      WHERE id = :questionId AND checking_by = COALESCE(:holder, checking_by)`,
    )
    .run({ questionId, holder });
  return released.changes > 0;
}

/** 关掉了这个功能：所有进程下一次要查之前都会停下。 */
export function releaseAllChecks(db: InboxDb): void {
  db.exec("UPDATE agent_questions SET checking_by = NULL, checking_at = NULL");
}

/**
 * 存下这次查到的回复，并判断答到哪里了。同一条随生成变长时更新，这次没有返回的留着：
 * 隔了几天再查，平台可能已经不给了。认领已经不在时什么都不写。
 */
export function saveAnswer(
  db: InboxDb,
  check: { questionId: string; holder: string },
  progress: AnswerProgress,
): { changed: boolean; settled: boolean } {
  const { questionId, holder } = check;
  const row = findQuestion(db, questionId);
  if (row?.checking_by !== holder) return { changed: false, settled: true };
  const save = statement(
    db,
    `INSERT INTO agent_replies (question_id, remote_id, sent_at, text, readable)
    VALUES (:questionId, :id, :sentAt, :text, :readable)
    ON CONFLICT (question_id, remote_id) DO UPDATE SET text = excluded.text,
      readable = excluded.readable
    WHERE text <> excluded.text OR readable <> excluded.readable`,
  );
  let changed = false;
  for (const { id, sentAt, text, readable } of progress.replies.slice(-MAX_REPLIES))
    if (
      save.run({
        questionId,
        id,
        sentAt,
        text: readable ? clip(text, MAX_REPLY_CHARS) : "",
        readable: Number(readable),
      }).changes > 0
    )
      changed = true;
  const { state: judged, settled } = judgeAnswer(progress);
  const state = !changed && keepsState(row.state, progress) ? row.state : judged;
  if (state !== row.state || row.issue !== null) {
    db.prepare("UPDATE agent_questions SET state = ?, issue = NULL WHERE id = ?").run(
      state,
      questionId,
    );
    changed = true;
  }
  return { changed, settled };
}

/** 再查一次时没有查到新的：以前有回复的不能改成没有回复，看起来答完了的不退回“正在回复”。 */
function keepsState(state: AnswerState, progress: AnswerProgress): boolean {
  if (progress.replies.length === 0) return state !== "waiting";
  return (
    state === "looks-answered" && judgeAnswer({ ...progress, quiet: Infinity }).state === state
  );
}

/** 这次没有查成。答到哪里保持原样，不能因此说成没有回复。 */
export function noteCheckFailed(
  db: InboxDb,
  check: { questionId: string; holder: string },
  issue: InboxIssue,
): boolean {
  const value = JSON.stringify(issue);
  const noted = db
    .prepare(
      `UPDATE agent_questions SET issue = :value
      WHERE id = :questionId AND checking_by = :holder AND issue IS NOT :value`,
    )
    .run({ ...check, value });
  return noted.changes > 0;
}

export function requireQuestion(db: InboxDb, id: string): QuestionRow {
  const row = findQuestion(db, id);
  if (!row) throw new InboxError("not-found");
  return row;
}

function findQuestion(db: InboxDb, id: string): QuestionRow | null {
  const row = db.prepare("SELECT * FROM agent_questions WHERE id = ?").get(id);
  return (row as QuestionRow | undefined) ?? null;
}

function isHeld(row: QuestionRow, now: number): boolean {
  return row.checking_by !== null && Math.abs(now - (row.checking_at ?? 0)) < CLAIM_STALE_MS;
}

const NOT_SENT: Partial<Record<InboxSend["status"], AgentAnswerState>> = {
  sending: "sending",
  unknown: "send-unknown",
  failed: "send-failed",
};

/** 有没有发出去只看发送记录，不在问题里另存一份，程序中断后也不会对不上。 */
function toQuestion(db: InboxDb, row: QuestionRow, json: JsonReader, now: number): AgentQuestion {
  const record = findSend(db, row.id);
  const send = record && toSend(record, json, now);
  const notSent = send ? NOT_SENT[send.status] : undefined;
  const replies = db
    .prepare(
      `SELECT remote_id AS id, sent_at AS sentAt, text, readable FROM agent_replies
      WHERE question_id = ? ORDER BY sent_at, rowid`,
    )
    .all(row.id) as unknown as Array<Omit<AgentReply, "readable"> & { readable: number }>;
  return {
    id: row.id,
    contactId: row.contact_id,
    text: row.text,
    askedAt: row.asked_at,
    state: notSent ?? row.state,
    issue: notSent ? (send?.issue ?? null) : json.read(ISSUE, row.issue, row.id),
    replies: replies.map(({ id, sentAt, text, readable }) => ({
      id,
      sentAt,
      text,
      readable: readable === 1,
    })),
    checking: !notSent && isHeld(row, now),
    previousUnanswered: followsUnanswered(db, row),
  };
}

/**
 * 问这个之前不久发出去的，有还没答完的。不能只看上一个：它下面显示的可能是更早那个的回答，它自己的
 * 回答就会接着落到这一个下面。以后再查到了回复，就不再这么说。
 */
function followsUnanswered(db: InboxDb, row: QuestionRow): boolean {
  const recent = db
    .prepare(
      `SELECT q.state FROM agent_questions q LEFT JOIN sends s ON s.request_id = q.id
      WHERE q.contact_id = :contactId AND s.status IS NOT 'failed'
        AND ABS(:askedAt - q.asked_at) < ${LATE_REPLY_MS}
        AND q.rowid < (SELECT rowid FROM agent_questions WHERE id = :id)`,
    )
    .all({ contactId: row.contact_id, askedAt: row.asked_at, id: row.id }) as Array<
    Pick<QuestionRow, "state">
  >;
  return recent.some(({ state }) => !isFinished(state));
}

function toContact(row: ContactRow): AgentContact {
  return {
    id: row.id,
    accountId: row.account_id,
    connectorId: row.connector_id,
    name: row.name,
    code: row.code,
    lastAskedAt: row.last_asked_at,
  };
}
