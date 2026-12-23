import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { failureFields } from "./failure.js";
import { dropOrphanJobs } from "./jobStore.js";
import { retentionStart } from "./receiving.js";
import { readSettings, readValue, writeValue } from "./settingsStore.js";

const DAY_MS = 24 * 60 * 60_000;
const CHECK_INTERVAL_MS = 60 * 60_000;
/** 没处理完的事项最多多留到这么久。 */
const MAX_OPEN_DAYS = 90;
/** 自动回复的间隔最长 7 天；保留期更短时也多留一阵，用来判断间隔。记录里没有正文。 */
const AUTO_REPLY_DAYS = 14;
/** 一次事务删这么多行。 */
const BATCH_ROWS = 2_000;
const CLEANED_AT_KEY = "cleaned-at";

interface RetentionDependencies {
  database: InboxDatabase;
  logger: ServiceLogger;
  onChanged(): void;
}

/** 每天清理一次过了保留期的内容。哪个进程先看到就由哪个做。 */
export class RetentionCleaner {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private closed = false;

  constructor(private readonly deps: RetentionDependencies) {}

  /** 打开库之后调用；没有库时不留定时器。 */
  start(): void {
    if (this.closed) return;
    this.timer ??= setInterval(() => this.run(false), CHECK_INTERVAL_MS).unref();
    this.run(false);
  }

  /** 用户把保留期改短了，马上清理。 */
  cleanNow(): void {
    this.run(true);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  private run(force: boolean): void {
    if (this.closed) return;
    if (this.running) {
      this.again ||= force;
      return;
    }
    this.running = this.clean(force)
      .catch((error: unknown) =>
        this.deps.logger.warn(undefined, "inbox cleanup failed", failureFields(error)),
      )
      .finally(() => {
        this.running = null;
        if (!this.again) return;
        this.again = false;
        this.run(true);
      });
  }

  private async clean(force: boolean): Promise<void> {
    const { database, logger } = this.deps;
    const now = Date.now();
    const due = await database.write((db) => {
      const cleanedAt = readValue(db, CLEANED_AT_KEY);
      // 系统时间往回调过时，记下的时间在将来，也算该清理了。
      if (!force && typeof cleanedAt === "number" && Math.abs(now - cleanedAt) < DAY_MS)
        return false;
      writeValue(db, CLEANED_AT_KEY, now);
      return true;
    }, false);
    if (!due) return;
    let removed = 0;
    await database.writeInBatches((db) => {
      const batch = this.closed ? 0 : removeExpiredBatch(db, now);
      removed += batch;
      return batch === BATCH_ROWS;
    });
    await database.write((db) => removeExpiredRest(db, now), undefined);
    if (removed === 0) return;
    logger.info(undefined, "inbox cleanup finished", { messages: removed });
    this.deps.onChanged();
  }
}

/** 已结束的事项到保留期就删，还没处理完的留到 90 天；消息跟着所在的事项。返回删了几条消息。 */
function removeExpiredBatch(db: InboxDb, now: number): number {
  const cutoff = retentionStart(readSettings(db), now);
  const oldest = Math.min(cutoff, now - MAX_OPEN_DAYS * DAY_MS);
  db.prepare(
    `DELETE FROM items WHERE last_message_at < :oldest
      OR (last_message_at < :cutoff AND status IN ('replied', 'done', 'ignored'))`,
  ).run({ cutoff, oldest });
  const deleted = db
    .prepare(
      `DELETE FROM messages WHERE rowid IN (
        SELECT m.rowid FROM messages m LEFT JOIN items i ON i.id = m.item_id
        WHERE m.sent_at < :cutoff
          AND (i.id IS NULL OR i.status NOT IN ('open', 'snoozed') OR m.sent_at < :oldest)
        LIMIT ${BATCH_ROWS})`,
    )
    .run({ cutoff, oldest });
  return Number(deleted.changes);
}

function removeExpiredRest(db: InboxDb, now: number): void {
  const cutoff = retentionStart(readSettings(db), now);
  // 事项还在、最早的几条已经删掉的，从剩下的第一条算起。
  db.exec(`UPDATE items SET
      message_count = (SELECT COUNT(*) FROM messages WHERE item_id = items.id),
      (first_message_id, first_message_at) = (SELECT id, sent_at FROM messages
        WHERE item_id = items.id ORDER BY sent_at, rowid LIMIT 1)
    WHERE NOT EXISTS (SELECT 1 FROM messages WHERE id = items.first_message_id)
      AND EXISTS (SELECT 1 FROM messages WHERE item_id = items.id)`);
  for (const [table, column, before] of [
    ["sends", "started_at", cutoff],
    ["digests", "created_at", cutoff],
    ["agent_questions", "asked_at", cutoff],
    ["skipped_ranges", "to_at", cutoff],
    ["auto_replies", "sent_at", Math.min(cutoff, now - AUTO_REPLY_DAYS * DAY_MS)],
  ] as const)
    db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(before);
  dropOrphanJobs(db);
}
