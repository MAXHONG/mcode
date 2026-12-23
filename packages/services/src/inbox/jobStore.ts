import { randomUUID } from "node:crypto";
import type { InboxDb } from "./database.js";

/** triage、draft 的 target 是事项 id，digest 的是摘要 id。 */
export type JobKind = "triage" | "draft" | "digest";

const SOON_MS = 2 * 60_000;

/** 还在等第一次做：正在做的和做失败过的，再次排队时从头算起。 */
const FIRST_QUEUED = `CASE WHEN claimed_by IS NULL AND attempts = 0 THEN queued_at
  ELSE excluded.queued_at END`;

/**
 * 排队。同一个对象只有一行；再次排队时按新的时间算，但从第一次排队起最多推迟 maxDelayMs，
 * 否则对方一直发消息就永远轮不到。正在做的那次随之作废：它看到的内容已经旧了。
 * 要和触发它的写入放在同一个事务里，程序中断也不会漏。
 */
export function enqueue(
  db: InboxDb,
  job: { kind: JobKind; targetId: string; delayMs?: number; maxDelayMs?: number },
  now: number,
): void {
  const delay = job.delayMs ?? 0;
  db.prepare(
    `INSERT INTO jobs (id, kind, target_id, queued_at, run_at)
    VALUES (:id, :kind, :targetId, :now, :runAt)
    ON CONFLICT (kind, target_id) DO UPDATE SET queued_at = ${FIRST_QUEUED},
      run_at = MIN(excluded.run_at, ${FIRST_QUEUED} + :maxDelay),
      attempts = 0, claimed_by = NULL, claimed_at = NULL`,
  ).run({
    id: randomUUID(),
    kind: job.kind,
    targetId: job.targetId,
    now,
    runAt: now + delay,
    maxDelay: job.maxDelayMs ?? delay,
  });
}

/** 马上要做的有多少。等着重试或推到明天的不算，否则界面会一直显示“正在整理”。 */
export function countJobs(db: InboxDb, now: number): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE run_at <= ?").get(now + SOON_MS);
  return (row as { count: number }).count;
}

/** 事项或摘要已经删掉的，任务也不用做了。 */
export function dropOrphanJobs(db: InboxDb): void {
  db.exec(`DELETE FROM jobs
    WHERE (kind = 'digest' AND target_id NOT IN (SELECT id FROM digests))
      OR (kind <> 'digest' AND target_id NOT IN (SELECT id FROM items))`);
}
