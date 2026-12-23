import type { InboxDatabase, InboxDb } from "./database.js";
import { insertDigest } from "./digestStore.js";
import { enqueue } from "./jobStore.js";
import { localTime } from "./modelRequests.js";
import { readSettings } from "./settingsStore.js";

/** 每天这个钟点之后写当天的；上一份写到哪里，这一份就从哪里接着。 */
const DIGEST_HOUR = 18;
/** 刚开机、刚过六点时，消息可能还没有收到那个时间；最多等这么久，仍收不全就照现有的写。 */
const MAX_WAIT_FOR_MESSAGES_MS = 15 * 60_000;
const RECHECK_MS = 60_000;

interface PendingRow {
  id: string;
  digest_through: number | null;
  complete_until: number | null;
}

/** 给关注的会话登记每日摘要。机器一直没开时只补最近的一次。 */
export class DailyDigests {
  /** 第一次看到这一份该写了的时间；休眠醒来时重新等消息补上。 */
  private noticed: { dueAt: number; at: number } | null = null;

  constructor(private readonly database: InboxDatabase) {}

  /** 返回有没有登记新的，以及下次什么时候再来看；没有要写的会话时 nextAt 为 null。 */
  async schedule(now: number): Promise<{ created: boolean; nextAt: number | null }> {
    const today = localTime(now, 0, DIGEST_HOUR);
    const passed = today <= now;
    const dueAt = passed ? today : localTime(now, -1, DIGEST_HOUR);
    const nextDueAt = passed ? localTime(now, 1, DIGEST_HOUR) : today;
    const pending = await this.database.read((db) => listPending(db, dueAt), []);
    if (pending.length === 0) return { created: false, nextAt: nextDueAt };

    if (this.noticed?.dueAt !== dueAt) this.noticed = { dueAt, at: now };
    const waited = now - this.noticed.at >= MAX_WAIT_FOR_MESSAGES_MS;
    const ready = pending.filter((row) => waited || (row.complete_until ?? 0) >= dueAt);
    const from = localTime(dueAt, -1, DIGEST_HOUR);
    const created =
      ready.length > 0 &&
      (await this.database.write(
        (db) => createDigests(db, ready, { from, to: dueAt }, now),
        false,
      ));
    const nextAt = ready.length < pending.length ? now + RECHECK_MS : nextDueAt;
    return { created, nextAt };
  }
}

function listPending(db: InboxDb, dueAt: number): PendingRow[] {
  if (!readSettings(db).dailyDigest) return [];
  return db
    .prepare(
      `SELECT c.id, c.digest_through, a.complete_until
      FROM conversations c JOIN accounts a ON a.id = c.account_id
      WHERE c.mode = 'followed' AND COALESCE(c.digest_through, 0) < ?`,
    )
    .all(dueAt) as unknown as PendingRow[];
}

/** 几个进程可能同时来登记，逐个再看一遍。这段时间没有别人说话的不写。 */
function createDigests(
  db: InboxDb,
  ready: readonly PendingRow[],
  day: { from: number; to: number },
  now: number,
): boolean {
  let created = false;
  const stillPending = new Set(listPending(db, day.to).map((row) => row.id));
  for (const { id, digest_through: through } of ready) {
    if (!stillPending.has(id)) continue;
    const from = Math.max(through ?? 0, day.from);
    if (hasNews(db, id, from, day.to) && !hasDaily(db, id, from, day.to)) {
      const targetId = insertDigest(
        db,
        { conversationId: id, from, to: day.to, kind: "daily" },
        now,
      );
      enqueue(db, { kind: "digest", targetId }, now);
      created = true;
    }
    db.prepare("UPDATE conversations SET digest_through = ? WHERE id = ?").run(day.to, id);
  }
  return created;
}

function hasNews(db: InboxDb, conversationId: string, from: number, to: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM messages WHERE conversation_id = ? AND sent_at >= ? AND sent_at < ?
        AND mine = 0 AND recalled = 0 AND kind <> 'system' LIMIT 1`,
    )
    .get(conversationId, from, to);
  return row !== undefined;
}

/** 当天取消关注又重新关注时，不再写一份差不多的。 */
function hasDaily(db: InboxDb, conversationId: string, from: number, to: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM digests WHERE conversation_id = ? AND kind = 'daily'
        AND (from_at = ? OR to_at = ?) LIMIT 1`,
    )
    .get(conversationId, from, to);
  return row !== undefined;
}
