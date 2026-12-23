import type { LibraryIssue } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import {
  type DocumentCard,
  type DocumentRow,
  issueParams,
  SELECT_DOCUMENT,
  writeCard,
} from "./documentRows.js";
import { getRow, mergeCard } from "./documentStore.js";
import { type ReadPoint, replaceReadPoints } from "./pointStore.js";

/** 心跳超过这个时长没有更新，视为持有者已经退出，别的进程可以接手。 */
export const CLAIM_STALE_MS = 2 * 60_000;
/** 临时错误的重试间隔；用完后标为 failed。 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
export const MAX_READ_RETRIES = RETRY_DELAYS_MS.length;

export interface ReadingClaim {
  documentId: string;
  holder: string;
  /** 认领时的内容版本；期间重新排队或内容变化都会使它失效，用户改卡片不会。 */
  contentRevision: number;
}

const HELD = `id = :documentId AND claimed_by = :holder AND content_revision = :contentRevision`;
const RELEASED = `claimed_by = NULL, claimed_at = NULL, progress_done = 0, progress_total = 0,
  revision = revision + 1, updated_at = :now`;

function claimParams(claim: ReadingClaim) {
  return {
    documentId: claim.documentId,
    holder: claim.holder,
    contentRevision: claim.contentRevision,
  };
}

/** 认领下一篇。别的进程正在整理时返回 null：同一时刻全机只整理一篇。 */
export function claimNext(db: LibraryDb, holder: string, now: number): ReadingClaim | null {
  const live = db
    .prepare("SELECT 1 FROM documents WHERE status = 'reading' AND claimed_at > ? LIMIT 1")
    .get(now - CLAIM_STALE_MS);
  if (live) return null;
  const next = db
    .prepare(
      `${SELECT_DOCUMENT} WHERE d.status = 'reading'
        OR (d.status = 'queued' AND (d.retry_at IS NULL OR d.retry_at <= ?))
      ORDER BY d.queued_at, d.imported_at, d.rowid LIMIT 1`,
    )
    .get(now) as unknown as DocumentRow | undefined;
  if (!next) return null;
  db.prepare(
    `UPDATE documents SET status = 'reading', claimed_by = :holder, claimed_at = :now,
      issue_code = NULL, issue_detail = NULL, retry_at = NULL,
      progress_done = 0, progress_total = 0, revision = revision + 1, updated_at = :now
    WHERE id = :id`,
  ).run({ id: next.id, holder, now });
  return { documentId: next.id, holder, contentRevision: next.content_revision };
}

/** 没有可认领的文档时，下一次值得再看的时间：别的进程的认领失效，或退避到期。 */
export function nextClaimAt(db: LibraryDb): number | null {
  const row = db
    .prepare(
      `SELECT COALESCE(
        MIN(CASE status WHEN 'reading' THEN claimed_at + ${CLAIM_STALE_MS} END),
        MIN(CASE status WHEN 'queued' THEN retry_at END)) AS at
      FROM documents WHERE status IN ('queued', 'reading')`,
    )
    .get() as { at: number | null };
  return row.at;
}

/** 更新心跳和进度；返回 false 表示认领已经失效。 */
export function keepClaim(
  db: LibraryDb,
  claim: ReadingClaim,
  progress: { done: number; total: number } | null,
  now: number,
): boolean {
  const updated = db
    .prepare(
      `UPDATE documents SET claimed_at = :now, progress_done = COALESCE(:done, progress_done),
        progress_total = COALESCE(:total, progress_total) WHERE ${HELD}`,
    )
    .run({
      ...claimParams(claim),
      now,
      done: progress?.done ?? null,
      total: progress?.total ?? null,
    });
  return updated.changes === 1;
}

/** 放弃这次整理并放回队列，不计入失败次数。 */
export function releaseClaim(db: LibraryDb, claim: ReadingClaim, now: number): void {
  db.prepare(`UPDATE documents SET status = 'queued', ${RELEASED} WHERE ${HELD}`).run({
    ...claimParams(claim),
    now,
  });
}

/** 提交结果。认领失效时返回 null，结果整份丢弃。 */
export function completeReading(
  db: LibraryDb,
  claim: ReadingClaim,
  result: { card: DocumentCard; points: readonly ReadPoint[]; issue: LibraryIssue | null },
  now: number,
): { points: number } | null {
  const committed = db
    .prepare(
      `UPDATE documents SET status = :status, issue_code = :issue_code, issue_detail = :issue_detail,
        attempts = 0, retry_at = NULL, read_at = :now, read_hash = content_hash,
        source_state = CASE source_state WHEN 'missing' THEN 'missing' ELSE 'current' END, ${RELEASED}
      WHERE ${HELD}`,
    )
    .run({
      ...claimParams(claim),
      status: result.issue ? "partial" : "ready",
      ...issueParams(result.issue),
      now,
    });
  const row = committed.changes === 1 ? getRow(db, claim.documentId) : null;
  if (!row) return null;
  writeCard(db, row.id, row.file_name, mergeCard(row, result.card));
  return { points: replaceReadPoints(db, row.id, result.points) };
}

/** 记录失败。临时错误按间隔重试，次数用完或其他错误标为 failed。 */
export function failReading(
  db: LibraryDb,
  claim: ReadingClaim,
  failure: { issue: LibraryIssue; transient: boolean },
  now: number,
): void {
  const attempts = getRow(db, claim.documentId)?.attempts ?? 0;
  const delay = failure.transient ? RETRY_DELAYS_MS[attempts] : undefined;
  db.prepare(
    `UPDATE documents SET status = :status, issue_code = :issue_code, issue_detail = :issue_detail,
      attempts = :attempts, retry_at = :retry_at, ${RELEASED}
    WHERE ${HELD}`,
  ).run({
    ...claimParams(claim),
    status: delay === undefined ? "failed" : "queued",
    ...issueParams(failure.issue),
    attempts: attempts + 1,
    retry_at: delay === undefined ? null : now + delay,
    now,
  });
}
