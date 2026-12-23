import type { ConnectorIssue } from "@mcode/shared";
import type { AccountRow } from "./accountStore.js";
import type { ConnectorsDb } from "./database.js";
import { acquireLease, HELD_LEASE, type LeaseHold } from "./leaseStore.js";

/** 同步进度的写入。除了接手，都在同一个事务里核对租约：已经被接管的进程写不进来。 */

/** 接手一个账号。上一个进程在同步途中退出时，这里马上重新开始，不等下一次定时。 */
export function takeOverAccount(
  db: ConnectorsDb,
  accountId: string,
  holder: string,
  staleMs: number,
): LeaseHold | null {
  const hold = acquireLease(db, accountId, holder, staleMs);
  if (hold)
    db.prepare(
      `UPDATE accounts SET next_sync_at = NULL, sync_started_at = NULL, sync_source_id = NULL
      WHERE id = ? AND sync_started_at IS NOT NULL`,
    ).run(accountId);
  return hold;
}

/** 开始一次同步并取走请求；之后再来的请求会在这次结束后另跑一次。 */
export function startSync(db: ConnectorsDb, hold: LeaseHold, now: number): boolean {
  const started = db
    .prepare(
      `UPDATE accounts SET sync_started_at = :now, sync_source_id = NULL,
        sync_requested_at = NULL, sync_request = NULL
      WHERE id = :accountId AND state = 'signed-in' AND paused = 0 AND ${HELD_LEASE}`,
    )
    .run({ ...hold, now });
  return started.changes === 1;
}

export function setSyncSource(db: ConnectorsDb, hold: LeaseHold, sourceId: string): void {
  db.prepare(
    `UPDATE accounts SET sync_source_id = :sourceId WHERE id = :accountId AND ${HELD_LEASE}`,
  ).run({ ...hold, sourceId });
}

/** 中途停下（停用、退出程序）：谁接着负责，谁就从头再列一次。 */
export function interruptSync(db: ConnectorsDb, hold: LeaseHold): void {
  db.prepare(
    `UPDATE accounts SET sync_started_at = NULL, sync_source_id = NULL, next_sync_at = NULL
    WHERE id = :accountId AND sync_started_at IS NOT NULL AND ${HELD_LEASE}`,
  ).run({ ...hold });
}

export interface SyncOutcome {
  issue: ConnectorIssue | null;
  failures: number;
  /** 完整列了一遍时有值。 */
  completed: { calls: number } | null;
  nextSyncAt: number;
}

export function finishSync(
  db: ConnectorsDb,
  hold: LeaseHold,
  account: AccountRow,
  outcome: SyncOutcome,
  now: number,
): void {
  db.prepare(
    `UPDATE accounts SET sync_started_at = NULL, sync_source_id = NULL
    WHERE id = :accountId AND ${HELD_LEASE}`,
  ).run({ ...hold });
  // 期间重新登录过的账号已经安排了新的同步，这次的结果不能盖住它。
  db.prepare(
    `UPDATE accounts SET issue = :issue, sync_failures = :failures, next_sync_at = :nextSyncAt,
      synced_at = CASE WHEN :completed THEN :now ELSE synced_at END,
      sync_calls = COALESCE(:calls, sync_calls), updated_at = :now
    WHERE id = :accountId AND state = 'signed-in' AND credential_revision = :revision
      AND ${HELD_LEASE}`,
  ).run({
    ...hold,
    revision: account.credential_revision,
    issue: outcome.issue ? JSON.stringify(outcome.issue) : null,
    failures: outcome.failures,
    nextSyncAt: Math.round(outcome.nextSyncAt),
    completed: Number(outcome.completed !== null),
    calls: outcome.completed?.calls ?? null,
    now,
  });
}
