import { createHash, randomUUID } from "node:crypto";
import {
  type AssistantMessage,
  type AssistantTaskState,
  type AssistantThreadSummary,
  ConnectorError,
  plainLabel,
} from "@mcode/shared";
import { type AssistantDb, statement } from "./database.js";
import { findGuide } from "./guides/index.js";
import { readJson } from "./jsonColumns.js";

const MAX_TITLE_CHARS = 60;

interface MessageRow {
  id: string;
  task_id: string;
  role: AssistantMessage["role"];
  text: string;
  rows_id: string | null;
  guides: string;
  /** AI 建议退回时的 AssistantMessage.undo，JSON。 */
  undo: string | null;
  /** AssistantMessage.reading，JSON。 */
  reading: string | null;
  created_at: number;
}

const PARTIAL_WORD = /[\p{Script=Latin}\p{Number}'’-]+$/u;

/** 第一句话太长时截短，不把英文单词切成两半。 */
function titleFrom(firstWords: string): string {
  const full = plainLabel(firstWords, firstWords.length);
  const cut = plainLabel(full, MAX_TITLE_CHARS);
  if (cut === full) return full;
  const splitsWord = PARTIAL_WORD.test(cut) && PARTIAL_WORD.test(full.charAt(cut.length));
  return `${((splitsWord && cut.replace(PARTIAL_WORD, "").trimEnd()) || cut).trimEnd()}…`;
}

export function insertThread(db: AssistantDb, firstWords: string, now: number): string {
  const id = randomUUID();
  statement(db, "INSERT INTO threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(
    id,
    titleFrom(firstWords),
    now,
    now,
  );
  return id;
}

/** 问的是哪一篇。标题多半是“总结这份文档”，光看它分不清几段对话。 */
const FIRST_DOCUMENT = `(SELECT d.title FROM tasks t JOIN task_documents d ON d.task_id = t.id
  WHERE t.thread_id = threads.id ORDER BY t.started_at, t.rowid, d.number LIMIT 1) AS document`;

/** 给了 libraryId 时只列用到或改过这一篇的，给了 threadIds 时只列这几段。 */
export function listThreads(
  db: AssistantDb,
  { libraryId, threadIds, limit }: { libraryId?: string; threadIds?: string[]; limit: number },
): AssistantThreadSummary[] {
  const used = `AND EXISTS (SELECT 1 FROM tasks t JOIN task_documents d ON d.task_id = t.id
    WHERE t.thread_id = threads.id AND d.library_id = :libraryId)`;
  const among = "AND id IN (SELECT value FROM json_each(:threadIds))";
  const rows = statement(
    db,
    `SELECT id, title, updated_at AS updatedAt, ${FIRST_DOCUMENT}, (SELECT state FROM tasks t
      WHERE t.thread_id = threads.id ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1) AS state
    FROM threads WHERE 1 ${libraryId ? used : ""} ${threadIds ? among : ""}
    ORDER BY updated_at DESC, rowid DESC LIMIT :limit`,
  ).all({
    limit,
    ...(libraryId ? { libraryId } : {}),
    ...(threadIds ? { threadIds: JSON.stringify(threadIds) } : {}),
  });
  return rows as unknown as Array<AssistantThreadSummary & { state: AssistantTaskState | null }>;
}

/** 用户点名过的文档，最近说过话的对话在前。打开过的以平台的编号为准。 */
export function namedInThreads(
  db: AssistantDb,
  connector: string,
): Array<{ threadId: string; url: string | null; remoteId: string | null }> {
  return statement(
    db,
    `SELECT t.thread_id AS threadId, coalesce(n.url, d.url) AS url, d.remote_id AS remoteId
    FROM named_documents n JOIN tasks t ON t.id = n.task_id JOIN threads ON threads.id = t.thread_id
      LEFT JOIN task_documents d ON d.task_id = n.task_id AND d.number = n.document
    WHERE coalesce(d.connector, n.connector) = ? ORDER BY threads.updated_at DESC, threads.rowid DESC`,
  ).all(connector) as Array<{ threadId: string; url: string | null; remoteId: string | null }>;
}

export function findThread(
  db: AssistantDb,
  id: string,
): Omit<AssistantThreadSummary, "state"> | null {
  const row = statement(
    db,
    `SELECT id, title, updated_at AS updatedAt, ${FIRST_DOCUMENT} FROM threads WHERE id = ?`,
  ).get(id);
  return (row as Omit<AssistantThreadSummary, "state"> | undefined) ?? null;
}

export function deleteThread(db: AssistantDb, id: string): boolean {
  return statement(db, "DELETE FROM threads WHERE id = ?").run(id).changes === 1;
}

export function addMessage(
  db: AssistantDb,
  message: {
    threadId: string;
    taskId: string;
    role: AssistantMessage["role"];
    text: string;
    rowsId?: string | null;
    guides?: readonly string[];
    undo?: AssistantMessage["undo"];
    reading?: AssistantMessage["reading"];
    /** 不用交给模型的用户的话。 */
    isHandled?: boolean;
  },
  now: number,
): void {
  statement(
    db,
    `INSERT INTO messages (id, thread_id, task_id, role, text, rows_id, guides, undo, reading,
      handled, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    message.threadId,
    message.taskId,
    message.role,
    message.text,
    message.rowsId ?? null,
    JSON.stringify(message.guides ?? []),
    message.undo ? JSON.stringify(message.undo) : null,
    message.reading ? JSON.stringify(message.reading) : null,
    message.role === "user" && !message.isHandled ? 0 : 1,
    now,
  );
}

export function listMessages(db: AssistantDb, threadId: string, now: number): AssistantMessage[] {
  const rows = statement(db, "SELECT * FROM messages WHERE thread_id = ? ORDER BY rowid").all(
    threadId,
  ) as unknown as MessageRow[];
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    text: row.text,
    taskId: row.task_id,
    rowsId: row.rows_id,
    guides: readJson<string[]>(row.guides, []).flatMap((id) => findGuide(id, now) ?? []),
    undo: readJson<AssistantMessage["undo"]>(row.undo, null),
    reading: readJson<AssistantMessage["reading"]>(row.reading, null),
    createdAt: row.created_at,
  }));
}

/** 还没有交给模型的用户的话，从早到晚。 */
export function newWords(db: AssistantDb, taskId: string): Array<{ id: string; text: string }> {
  return statement(
    db,
    `SELECT id, text FROM messages WHERE task_id = ? AND role = 'user' AND handled = 0
    ORDER BY rowid`,
  ).all(taskId) as Array<{ id: string; text: string }>;
}

export function markHandled(db: AssistantDb, messageIds: Iterable<string>): void {
  for (const id of messageIds)
    statement(db, "UPDATE messages SET handled = 1 WHERE id = ?").run(id);
}

/** 读出来就算交过了。 */
export function takeNewWords(db: AssistantDb, taskId: string): string[] {
  const words = newWords(db, taskId);
  markHandled(
    db,
    words.map(({ id }) => id),
  );
  return words.map(({ text }) => text);
}

export function hasNewWords(db: AssistantDb, taskId: string): boolean {
  return (
    statement(
      db,
      "SELECT 1 FROM messages WHERE task_id = ? AND role = 'user' AND handled = 0 LIMIT 1",
    ).get(taskId) !== undefined
  );
}

/** 同一段对话里说过的话，从早到晚。 */
export function earlierWords(
  db: AssistantDb,
  threadId: string,
): Array<{ role: AssistantMessage["role"]; text: string; taskId: string }> {
  return statement(
    db,
    "SELECT role, text, task_id AS taskId FROM messages WHERE thread_id = ? AND handled = 1 ORDER BY rowid",
  ).all(threadId) as Array<{ role: AssistantMessage["role"]; text: string; taskId: string }>;
}

export function userWords(db: AssistantDb, threadId: string): string {
  const rows = statement(
    db,
    "SELECT text FROM messages WHERE thread_id = ? AND role = 'user' ORDER BY rowid",
  ).all(threadId) as Array<{ text: string }>;
  return rows.map(({ text }) => text).join("\n");
}

export function digestOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url");
}

/** 同一个请求编号做过的，返回那个任务；内容不一样时抛 conflict。 */
export function repeatedRequest(db: AssistantDb, id: string, digest: string): string | null {
  const row = statement(db, "SELECT task_id, digest FROM requests WHERE id = ?").get(id) as
    | { task_id: string; digest: string }
    | undefined;
  if (!row) return null;
  if (row.digest !== digest) throw new ConnectorError("conflict");
  return row.task_id;
}

export function rememberRequest(
  db: AssistantDb,
  request: { id: string; taskId: string; digest: string },
  now: number,
): void {
  statement(db, "INSERT INTO requests (id, task_id, digest, created_at) VALUES (?, ?, ?, ?)").run(
    request.id,
    request.taskId,
    request.digest,
    now,
  );
}
