import type { LibraryIssue } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { type DocumentCard, issueParams, writeCard } from "./documentRows.js";
import { getRow, mergeCard } from "./documentStore.js";
import { type ReadPoint, replaceReadPoints } from "./pointStore.js";

/** 心跳超过这个时长没有更新，视为持有者已经退出，别的进程可以接手。 */
export const CLAIM_STALE_MS = 2 * 60_000;
/** 临时错误的重试间隔；用完后标为 failed。 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
export const MAX_READ_RETRIES = RETRY_DELAYS_MS.length;
/** 在线文档可能正有人在写，停下这么久再整理，避免一篇反复花费模型用量。 */
const EDIT_SETTLE_MS = 10 * 60_000;

/** 平台给出的时间可能比本机快；将来的时间不当作正在编辑，否则会一直等下去。 */
export const SETTLED_AT = `CASE WHEN d.source_modified_at <= :now
  THEN d.source_modified_at + ${EDIT_SETTLE_MS} ELSE 0 END`;

/** 可以开始整理的时间：退避到期、账号恢复；不是用户点名的在线文档还要等编辑停下。 */
const READY_AT = `MAX(COALESCE(d.retry_at, 0), COALESCE(a.blocked_until, 0),
  CASE WHEN r.queued_for IS NULL THEN 0 ELSE ${SETTLED_AT} END)`;

/** 本进程能打开的文档：本机文件，以及连接器已经接上的在线文档。 */
const WAITING = `documents d LEFT JOIN remote_documents r ON r.document_id = d.id
  LEFT JOIN remote_accounts a ON a.connector = r.connector AND a.account_id = r.account_id
  WHERE d.status IN ('queued', 'reading')
    AND (r.document_id IS NULL OR r.connector IN (SELECT value FROM json_each(:connectors)))`;

export interface ReadingClaim {
  documentId: string;
  holder: string;
  /** 认领时的内容版本；期间重新排队或内容变化都会使它失效，用户改卡片不会。 */
  contentRevision: number;
  /** 在线文档的连接器；本机文件和上传的文件为 null。 */
  connector: string | null;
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

/** 正在整理的那一篇的认领什么时候失效；没有正在整理的时返回 null。 */
export function liveClaimEndsAt(db: LibraryDb, now: number): number | null {
  const row = db
    .prepare(
      `SELECT MIN(claimed_at) + ${CLAIM_STALE_MS} AS at FROM documents
      WHERE status = 'reading' AND claimed_at > ?`,
    )
    .get(now - CLAIM_STALE_MS) as { at: number | null };
  return row.at;
}

/**
 * 认领下一篇。别的进程正在整理时返回 null：同一时刻全机只整理一篇。
 * 本机文件和用户点名的按先后来；自动整理和整个来源一起整理的排在后面，从最近更新的开始。
 */
export function claimNext(
  db: LibraryDb,
  holder: string,
  connectors: readonly string[],
  now: number,
): ReadingClaim | null {
  if (liveClaimEndsAt(db, now) !== null) return null;
  const next = db
    .prepare(
      `SELECT d.id, d.content_revision, r.connector FROM ${WAITING} AND ${READY_AT} <= :now
      ORDER BY r.queued_for IS NOT NULL,
        CASE WHEN r.queued_for IS NULL THEN d.queued_at ELSE -d.source_modified_at END,
        d.queued_at, d.imported_at, d.rowid LIMIT 1`,
    )
    .get({ connectors: JSON.stringify(connectors), now }) as
    | { id: string; content_revision: number; connector: string | null }
    | undefined;
  if (!next) return null;
  db.prepare(
    `UPDATE documents SET status = 'reading', claimed_by = :holder, claimed_at = :now,
      issue_code = NULL, issue_detail = NULL, retry_at = NULL,
      progress_done = 0, progress_total = 0, revision = revision + 1, updated_at = :now
    WHERE id = :id`,
  ).run({ id: next.id, holder, now });
  return {
    documentId: next.id,
    holder,
    contentRevision: next.content_revision,
    connector: next.connector,
  };
}

/** 没有正在整理的文档、也没有可认领的时，最早一篇可以开始整理的时间。 */
export function nextClaimAt(
  db: LibraryDb,
  connectors: readonly string[],
  now: number,
): number | null {
  const row = db
    .prepare(`SELECT MIN(${READY_AT}) AS at FROM ${WAITING}`)
    .get({ connectors: JSON.stringify(connectors), now }) as { at: number | null };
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

export function holdsClaim(db: LibraryDb, claim: ReadingClaim): boolean {
  return db.prepare(`SELECT 1 FROM documents WHERE ${HELD}`).get(claimParams(claim)) !== undefined;
}

/** 放弃这次整理并放回队列，不计入失败次数。 */
export function releaseClaim(db: LibraryDb, claim: ReadingClaim, now: number): void {
  db.prepare(`UPDATE documents SET status = 'queued', ${RELEASED} WHERE ${HELD}`).run({
    ...claimParams(claim),
    now,
  });
}

export interface ReadingResult {
  card: DocumentCard;
  points: readonly ReadPoint[];
  issue: LibraryIssue | null;
}

/** 提交结果。认领失效时返回 null，结果整份丢弃。readHash 是整理的那个版本，默认为登记的版本。 */
export function completeReading(
  db: LibraryDb,
  claim: ReadingClaim,
  result: ReadingResult,
  now: number,
  readHash: string | null = null,
): { points: number } | null {
  const committed = db
    .prepare(
      `UPDATE documents SET status = :status, issue_code = :issue_code, issue_detail = :issue_detail,
        attempts = 0, retry_at = NULL, read_at = :now,
        read_hash = COALESCE(:readHash, content_hash),
        source_state = CASE source_state WHEN 'missing' THEN 'missing' ELSE 'current' END, ${RELEASED}
      WHERE ${HELD}`,
    )
    .run({
      ...claimParams(claim),
      status: result.issue ? "partial" : "ready",
      readHash,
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
