import { randomUUID } from "node:crypto";
import type { InboxDb } from "./database.js";
import type { JobKind } from "./jobStore.js";

/** 心跳超过这么久没有更新，说明认领它的进程已经退出，别的进程可以接手。 */
const CLAIM_STALE_MS = 2 * 60_000;
/** 所有进程加起来同时做几件；每件事同一时间只有一个请求。 */
const MAX_CLAIMS = 2;

/** 系统时间往回调过时，记下的时间在将来，也算没有更新。 */
const LIVE = `(claimed_at IS NOT NULL AND ABS(:now - claimed_at) <= ${CLAIM_STALE_MS})`;
/** 用户正在等结果的：点了起草、点了生成摘要。 */
const WAITED_FOR = `(kind = 'draft' OR target_id IN (SELECT id FROM digests WHERE kind = 'manual'))`;

export interface JobClaim {
  id: string;
  kind: JobKind;
  targetId: string;
  /** 之前失败了几次。 */
  attempts: number;
  /** 每次认领都不同：同一个进程里前后两次也不会混。 */
  token: string;
}

interface JobRow {
  id: string;
  kind: JobKind;
  target_id: string;
  attempts: number;
}

/** 认领下一件。名额满了或没有到时间的返回 null。urgentOnly 只要用户正在等、还没有失败过的。 */
export function claimJob(db: InboxDb, now: number, urgentOnly: boolean): JobClaim | null {
  const live = db.prepare(`SELECT COUNT(*) AS count FROM jobs WHERE ${LIVE}`).get({ now });
  if ((live as { count: number }).count >= MAX_CLAIMS) return null;
  const row = db
    .prepare(
      `SELECT id, kind, target_id, attempts FROM jobs
      WHERE run_at <= :now AND NOT ${LIVE}
        AND (:urgentOnly = 0 OR (attempts = 0 AND ${WAITED_FOR}))
      ORDER BY ${WAITED_FOR} DESC, kind = 'triage' DESC, run_at, rowid LIMIT 1`,
    )
    .get({ now, urgentOnly: Number(urgentOnly) }) as JobRow | undefined;
  if (!row) return null;
  const token = randomUUID();
  db.prepare("UPDATE jobs SET claimed_by = ?, claimed_at = ? WHERE id = ?").run(token, now, row.id);
  return { id: row.id, kind: row.kind, targetId: row.target_id, attempts: row.attempts, token };
}

const HELD = "id = :id AND claimed_by = :token";

/** 心跳。返回 false 表示认领已经失效：重新排了队、被取消，或被别的进程接手。 */
export function keepClaim(db: InboxDb, claim: JobClaim, now: number): boolean {
  const kept = db
    .prepare(`UPDATE jobs SET claimed_at = :now WHERE ${HELD}`)
    .run({ id: claim.id, token: claim.token, now });
  return kept.changes === 1;
}

export function holdsClaim(db: InboxDb, claim: JobClaim): boolean {
  const { id, token } = claim;
  return db.prepare(`SELECT 1 FROM jobs WHERE ${HELD}`).get({ id, token }) !== undefined;
}

/** 做完了。返回 false 时结果不能采用。 */
export function finishClaim(db: InboxDb, claim: JobClaim): boolean {
  const { id, token } = claim;
  return db.prepare(`DELETE FROM jobs WHERE ${HELD}`).run({ id, token }).changes === 1;
}

/** 交还认领，任务留着。next 为空时别的进程可以马上接着做。 */
export function returnClaim(
  db: InboxDb,
  claim: JobClaim,
  next?: { runAt: number; attempts: number },
): void {
  const { id, token } = claim;
  db.prepare(
    `UPDATE jobs SET claimed_by = NULL, claimed_at = NULL, run_at = COALESCE(:runAt, run_at),
      attempts = COALESCE(:attempts, attempts) WHERE ${HELD}`,
  ).run({ id, token, runAt: next?.runAt ?? null, attempts: next?.attempts ?? null });
}

/** 到了时间、现在没有人在做的。 */
export function listDueJobs(
  db: InboxDb,
  now: number,
): Array<{ id: string; kind: JobKind; targetId: string }> {
  const rows = db
    .prepare(`SELECT id, kind, target_id FROM jobs WHERE run_at <= :now AND NOT ${LIVE}`)
    .all({ now }) as unknown as JobRow[];
  return rows.map((row) => ({ id: row.id, kind: row.kind, targetId: row.target_id }));
}

export function moveJob(db: InboxDb, id: string, runAt: number): void {
  db.prepare("UPDATE jobs SET run_at = ?, claimed_by = NULL, claimed_at = NULL WHERE id = ?").run(
    runAt,
    id,
  );
}

export function deleteJob(db: InboxDb, id: string): void {
  db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
}

/** 下一件可以开始的时间；名额满了时是别人的认领最早失效的时间。没有任务时返回 null。 */
export function nextJobAt(db: InboxDb, now: number): number | null {
  const row = db
    .prepare(
      `SELECT MIN(run_at) FILTER (WHERE NOT ${LIVE}) AS free,
        MIN(claimed_at) FILTER (WHERE ${LIVE}) AS held, COUNT(*) FILTER (WHERE ${LIVE}) AS live
      FROM jobs`,
    )
    .get({ now }) as { free: number | null; held: number | null; live: number };
  const expiresAt = row.held === null ? null : row.held + CLAIM_STALE_MS;
  if (row.live >= MAX_CLAIMS || row.free === null) return expiresAt;
  return row.free;
}
