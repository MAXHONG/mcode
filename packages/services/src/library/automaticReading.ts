import type { LibraryDb } from "./database.js";
import { REQUEUE } from "./documentStore.js";
import { liveClaimEndsAt, SETTLED_AT } from "./readingClaims.js";
import type { AutomaticHold } from "./remoteOriginals.js";
import { withdrawReading } from "./remoteStore.js";
import { readAutomaticReads, readSettings, writeAutomaticReads } from "./settingsStore.js";

/**
 * 哪些在线文档进队列。自动整理不预先排队：队列空下来时才取最该整理的一篇，因此新导入的本机文件、
 * 用户点名的文档总在前面，随时改成“只登记标题”也没有积压。每天的数量记在库里，重启和
 * 另一个进程都看得到。
 */

const AUTO_READS_PER_DAY = 200;
/** 列表里看得到、打开时没有权限的，隔这么久再试一次；试一次就要用一次接口。 */
const DENIED_RECHECK_MS = 7 * 24 * 60 * 60_000;

/**
 * 可以自动整理的文档和最早的开始时间：自动整理的来源里还没读过的，以及读过之后又有更新的。
 * 同一篇一天只自动整理一次，编辑停下 10 分钟后才开始。只登记标题的来源不在其中，读过的也一样：
 * 用户没有同意把以后的更新发给模型，只标为原文有更新，再次用到时才读。
 */
const CANDIDATES = `SELECT d.id, d.source_modified_at, d.source_state = 'no-access' AS denied,
    MAX(${SETTLED_AT}, COALESCE(a.blocked_until, 0), COALESCE(r.denied_at + ${DENIED_RECHECK_MS}, 0),
      COALESCE((SELECT MAX(value ->> 'until') FROM json_each(:holds)
        WHERE value ->> 'connector' = r.connector AND value ->> 'accountId' = r.account_id), 0),
      CASE WHEN r.auto_read_at >= :today THEN :tomorrow ELSE 0 END) AS ready_at
  FROM documents d JOIN remote_documents r ON r.document_id = d.id
  LEFT JOIN remote_accounts a ON a.connector = r.connector AND a.account_id = r.account_id
  WHERE r.connector IN (SELECT value FROM json_each(:connectors))
    AND d.status IN ('listed', 'ready', 'partial')
    AND d.issue_code IS NOT 'source-unsupported'
    AND (d.source_state = 'changed' OR (d.source_state = 'current' AND d.status = 'listed')
      OR (d.source_state = 'no-access' AND r.denied_at IS NOT NULL))
    AND EXISTS (SELECT 1 FROM remote_memberships m JOIN remote_scopes s ON s.id = m.scope_id
      WHERE m.document_id = d.id AND s.read_policy = 'auto')`;

interface AutomaticReading {
  documentId: string;
  /** 早于或等于现在表示可以开始。 */
  readyAt: number;
}

/** 下一篇该自动整理的文档；没有指定模型、没有在线文档或都整理完了时返回 null。 */
export function nextAutomatic(
  db: LibraryDb,
  connectors: readonly string[],
  holds: readonly AutomaticHold[],
  now: number,
): AutomaticReading | null {
  if (connectors.length === 0 || !readSettings(db).readerModel) return null;
  // 模型正在出错：先等排队中的那篇重试，避免一次服务中断让很多篇都用掉当天的机会。
  // 平台没给出某一篇时不等：可能只有那一篇读不出来，后面的照常整理。
  const retrying = db
    .prepare(
      `SELECT 1 FROM documents WHERE status = 'queued' AND attempts > 0 AND retry_at > ?
        AND issue_code IS NOT 'open-failed' LIMIT 1`,
    )
    .get(now);
  if (retrying) return null;
  const { today, tomorrow } = localDay(now);
  const params = {
    connectors: JSON.stringify(connectors),
    holds: JSON.stringify(holds),
    today,
    tomorrow,
    now,
  };
  const candidates = `SELECT id AS documentId, ready_at AS readyAt FROM (${CANDIDATES})`;
  if (remainingToday(db, now) === 0) {
    const waiting = db.prepare(`${candidates} LIMIT 1`).get(params);
    return waiting ? { ...(waiting as unknown as AutomaticReading), readyAt: tomorrow } : null;
  }
  const next = db
    .prepare(
      `${candidates} ORDER BY ready_at > :now, CASE WHEN ready_at > :now THEN ready_at END,
        denied, source_modified_at DESC, id LIMIT 1`,
    )
    .get(params);
  return (next as AutomaticReading | undefined) ?? null;
}

/** 没有别的可整理时补一篇；返回是否补了。别的进程正在整理时由它自己补。 */
export function admitAutomatic(
  db: LibraryDb,
  connectors: readonly string[],
  holds: readonly AutomaticHold[],
  now: number,
): boolean {
  if (liveClaimEndsAt(db, now) !== null) return false;
  const next = nextAutomatic(db, connectors, holds, now);
  if (!next || next.readyAt > now) return false;
  enqueue(db, [next.documentId], "auto", now);
  countAutomatic(db, [next.documentId], now);
  return true;
}

function remainingToday(db: LibraryDb, now: number): number {
  return Math.max(0, AUTO_READS_PER_DAY - readAutomaticReads(db, localDay(now).name));
}

function countAutomatic(db: LibraryDb, ids: readonly string[], now: number): void {
  if (ids.length === 0) return;
  const { name } = localDay(now);
  writeAutomaticReads(db, name, readAutomaticReads(db, name) + ids.length);
  db.prepare(
    `UPDATE remote_documents SET auto_read_at = ?
    WHERE document_id IN (SELECT value FROM json_each(?))`,
  ).run(now, JSON.stringify(ids));
}

/** 本地时区的一天。用日历加一天，夏令时切换那天不是 24 小时。 */
function localDay(now: number): { name: string; today: number; tomorrow: number } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const name = [start.getFullYear(), start.getMonth() + 1, start.getDate()].join("-");
  start.setDate(start.getDate() + 1);
  return { name, today, tomorrow: start.getTime() };
}

/** 把整个来源里只登记了标题的文档排队，从最近更新的开始；不受每日上限约束。返回排了几篇。 */
export function requestScopeReading(db: LibraryDb, scopeId: string, now: number): number {
  const ids = selectIds(
    db,
    `${READABLE} AND d.id IN (SELECT document_id FROM remote_memberships WHERE scope_id = :scopeId)`,
    { scopeId },
  );
  enqueue(db, ids, "scope", now);
  return ids.length;
}

/** 用户点名的文档：排到后台整理的前面，已经在排队的也提前。返回新排了几篇。 */
export function requestDocumentReading(
  db: LibraryDb,
  documentIds: readonly string[],
  now: number,
): number {
  const ids = selectIds(db, "d.status = 'listed' AND d.id IN (SELECT value FROM json_each(:ids))", {
    ids: JSON.stringify(documentIds),
  });
  advance(db, documentIds, now);
  enqueue(db, ids, null, now);
  return ids.length;
}

/**
 * 回答引用到的文档：还没整理过的，以及整理之后又有更新的，读一次。内容刚刚已经为这个问题发给过
 * 同一方，整理好以后再问就能按要点查到；之后的更新要等再次引用。同样提前，但没有用户点名，
 * 所以算进每日上限，更新的一篇一天最多一次；没有指定模型时不排队。
 */
export function requestCitedReading(
  db: LibraryDb,
  documentIds: readonly string[],
  now: number,
): number {
  if (!readSettings(db).readerModel) return 0;
  const ids = selectIds(
    db,
    `(${READABLE} OR ${OUTDATED}) AND d.id IN (SELECT value FROM json_each(:ids))`,
    { ids: JSON.stringify(documentIds), today: localDay(now).today },
  ).slice(0, remainingToday(db, now));
  advance(db, documentIds, now);
  enqueue(db, ids, null, now);
  countAutomatic(db, ids, now);
  return ids.length;
}

/** 来源改成只登记标题：后台排队的退回去，用户点名的继续。返回退回的文档。 */
export function withdrawBackground(db: LibraryDb, scopeId: string, now: number): string[] {
  const ids = selectIds(
    db,
    `d.status IN ('queued', 'reading')
      AND d.id IN (SELECT m.document_id FROM remote_memberships m
        JOIN remote_documents r ON r.document_id = m.document_id
        WHERE m.scope_id = :scopeId AND r.queued_for IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM remote_memberships m JOIN remote_scopes s ON s.id = m.scope_id
        WHERE m.document_id = d.id AND s.read_policy = 'auto')`,
    { scopeId },
  );
  withdrawReading(db, ids, now);
  return ids;
}

/** 用户收回了模型：自动排上的退回去，免得没有选模型却一直提示有文档在等。 */
export function withdrawAutomatic(db: LibraryDb, now: number): void {
  const ids = selectIds(
    db,
    `d.id IN (SELECT document_id FROM remote_documents WHERE queued_for = 'auto')
      AND d.status IN ('queued', 'reading')`,
    {},
  );
  withdrawReading(db, ids, now);
}

/** 用户要求重新整理：不因为正文没变就跳过，也不再排在后面。 */
export function forgetReading(db: LibraryDb, documentIds: readonly string[]): void {
  db.prepare(
    `UPDATE remote_documents SET read_digest = NULL, queued_for = NULL
    WHERE document_id IN (SELECT value FROM json_each(?))`,
  ).run(JSON.stringify(documentIds));
}

const READABLE = "d.status = 'listed' AND d.source_state = 'current' AND d.issue_code IS NULL";
const OUTDATED = `d.status IN ('ready', 'partial') AND d.source_state = 'changed'
  AND EXISTS (SELECT 1 FROM remote_documents r
    WHERE r.document_id = d.id AND COALESCE(r.auto_read_at, 0) < :today)`;

function selectIds(
  db: LibraryDb,
  condition: string,
  params: Record<string, string | number>,
): string[] {
  const rows = db.prepare(`SELECT d.id FROM documents d WHERE ${condition}`).all(params);
  return (rows as Array<{ id: string }>).map((row) => row.id);
}

function advance(db: LibraryDb, documentIds: readonly string[], now: number): void {
  db.prepare(
    `UPDATE documents SET queued_at = :now WHERE id IN (SELECT r.document_id
      FROM remote_documents r JOIN json_each(:ids) wanted ON wanted.value = r.document_id
      WHERE r.queued_for IS NOT NULL) AND status = 'queued'`,
  ).run({ ids: JSON.stringify(documentIds), now });
  db.prepare(
    `UPDATE remote_documents SET queued_for = NULL
    WHERE document_id IN (SELECT value FROM json_each(?))`,
  ).run(JSON.stringify(documentIds));
}

function enqueue(
  db: LibraryDb,
  ids: readonly string[],
  queuedFor: "auto" | "scope" | null,
  now: number,
): void {
  const wanted = JSON.stringify(ids);
  db.prepare(
    `UPDATE documents SET ${REQUEUE} WHERE id IN (SELECT value FROM json_each(:wanted))`,
  ).run({ wanted, now });
  db.prepare(
    `UPDATE remote_documents SET queued_for = ?
    WHERE document_id IN (SELECT value FROM json_each(?))`,
  ).run(queuedFor, wanted);
}
