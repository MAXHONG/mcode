import { randomUUID } from "node:crypto";
import { type InboxDigest, InboxError, type InboxIssue } from "@mcode/shared";
import { type ConversationRefRow, toConversationRef } from "./conversationStore.js";
import type { InboxDb } from "./database.js";
import { ISSUE, type JsonReader, POINTS, TODOS } from "./jsonColumns.js";
import { getMessage, toMessage } from "./messageStore.js";

interface DigestRow extends Pick<
  ConversationRefRow,
  "account_id" | "connector_id" | "title" | "url"
> {
  id: string;
  conversation_id: string;
  conversation_kind: ConversationRefRow["kind"];
  from_at: number;
  to_at: number;
  kind: InboxDigest["kind"];
  status: InboxDigest["status"];
  issue: string | null;
  points: string;
  todos: string;
  message_count: number;
  incomplete: number;
  created_at: number;
}

/** 一条要点最多给界面看这么多条原话。依据的在库里都记着，撤回时要按它找。 */
const MAX_SOURCES = 10;

const SELECT = `SELECT d.*, c.account_id, a.connector_id, c.title, c.kind AS conversation_kind, c.url
  FROM digests d JOIN conversations c ON c.id = d.conversation_id
    JOIN accounts a ON a.id = c.account_id`;

/** 登记一份要写的摘要；同一段正在写时返回那一份的 id。和排队放在同一个事务里。 */
export function insertDigest(
  db: InboxDb,
  digest: Pick<InboxDigest, "from" | "to" | "kind"> & { conversationId: string },
  now: number,
): string {
  const { conversationId, from, to, kind } = digest;
  const writing = db
    .prepare(
      `SELECT id FROM digests WHERE conversation_id = ? AND from_at = ? AND to_at = ?
        AND status = 'writing'`,
    )
    .get(conversationId, from, to) as { id: string } | undefined;
  if (writing) return writing.id;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO digests (id, conversation_id, from_at, to_at, kind, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'writing', ?)`,
  ).run(id, conversationId, from, to, kind, now);
  return id;
}

/** 要写的一份摘要。 */
export interface DigestTarget {
  id: string;
  conversation_id: string;
  from_at: number;
  to_at: number;
  kind: InboxDigest["kind"];
  created_at: number;
}

export function findDigest(db: InboxDb, id: string): DigestTarget | null {
  const row = db
    .prepare(
      "SELECT id, conversation_id, from_at, to_at, kind, created_at FROM digests WHERE id = ?",
    )
    .get(id);
  return (row as DigestTarget | undefined) ?? null;
}

/** 开始写；上次没写成的重新标为正在写。已经删掉时返回 null。 */
export function startDigest(db: InboxDb, id: string): DigestTarget | null {
  db.prepare("UPDATE digests SET status = 'writing', issue = NULL WHERE id = ?").run(id);
  return findDigest(db, id);
}

export type DigestOutcome =
  | ({ status: "ready" } & Pick<InboxDigest, "points" | "todos" | "messageCount" | "incomplete">)
  | { status: "failed"; issue: InboxIssue };

/** 写回摘要。期间已经被删掉时返回 false。 */
export function finishDigest(db: InboxDb, digestId: string, outcome: DigestOutcome): boolean {
  const updated =
    outcome.status === "ready"
      ? db
          .prepare(
            `UPDATE digests SET status = 'ready', issue = NULL, points = ?, todos = ?,
              message_count = ?, incomplete = ? WHERE id = ?`,
          )
          .run(
            JSON.stringify(outcome.points),
            JSON.stringify(outcome.todos),
            outcome.messageCount,
            Number(outcome.incomplete),
            digestId,
          )
      : db
          .prepare("UPDATE digests SET status = 'failed', issue = ? WHERE id = ?")
          .run(JSON.stringify(outcome.issue), digestId);
  return updated.changes === 1;
}

/** 新的在前。 */
export function listDigests(
  db: InboxDb,
  query: { conversationId?: string; limit: number },
  json: JsonReader,
): InboxDigest[] {
  const rows = db
    .prepare(
      `${SELECT} WHERE :conversationId IS NULL OR d.conversation_id = :conversationId
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT :limit`,
    )
    .all({
      conversationId: query.conversationId ?? null,
      limit: query.limit,
    }) as unknown as DigestRow[];
  return rows.map((row) => toDigest(db, row, json));
}

export function readDigest(db: InboxDb, id: string, json: JsonReader): InboxDigest | null {
  const row = db.prepare(`${SELECT} WHERE d.id = ?`).get(id) as DigestRow | undefined;
  return row ? toDigest(db, row, json) : null;
}

export function removeDigest(db: InboxDb, id: string): void {
  if (db.prepare("DELETE FROM digests WHERE id = ?").run(id).changes === 0)
    throw new InboxError("not-found");
  db.prepare("DELETE FROM jobs WHERE kind = 'digest' AND target_id = ?").run(id);
}

function toDigest(db: InboxDb, row: DigestRow, json: JsonReader): InboxDigest {
  const points = json.read(POINTS, row.points, row.id).map((point) => ({
    ...point,
    messageIds: point.messageIds.slice(0, MAX_SOURCES),
  }));
  const todos = json.read(TODOS, row.todos, row.id);
  const cited = new Set([
    ...points.flatMap((point) => point.messageIds),
    ...todos.flatMap((todo) => todo.messageId ?? []),
  ]);
  const sources = [...cited]
    .flatMap((id) => getMessage(db, id) ?? [])
    .filter((message) => message.recalled === 0)
    .toSorted((a, b) => a.sent_at - b.sent_at || a.row_id - b.row_id);
  return {
    id: row.id,
    conversation: toConversationRef({
      ...row,
      id: row.conversation_id,
      kind: row.conversation_kind,
    }),
    from: row.from_at,
    to: row.to_at,
    kind: row.kind,
    status: row.status,
    issue: json.read(ISSUE, row.issue, row.id),
    points,
    todos,
    sources: sources.map((message) => toMessage(message, json)),
    messageCount: row.message_count,
    incomplete: row.incomplete === 1,
    createdAt: row.created_at,
  };
}
