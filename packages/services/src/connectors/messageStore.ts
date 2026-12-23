import type { ConnectorIssue } from "@mcode/shared";
import { type AccountRow, getAccount, readMessagesIssue, resumeMessages } from "./accountStore.js";
import type { ConnectorsDb } from "./database.js";
import { HELD_LEASE, type LeaseHold } from "./leaseStore.js";

/** 收消息的进度和状态。除了“有人在看”和限流，都在同一个事务里核对租约。 */

/** 接手时还没有收过，先按定时收取显示；上次留下的问题要等收成一次才清掉。 */
export function startMessages(db: ConnectorsDb, hold: LeaseHold): void {
  db.prepare(
    `UPDATE accounts SET
      messages_state = CASE WHEN messages_issue IS NULL THEN 'polling' ELSE 'stopped' END
    WHERE id = :accountId AND ${HELD_LEASE}`,
  ).run({ ...hold });
}

export function stopMessages(db: ConnectorsDb, hold: LeaseHold): void {
  db.prepare(
    `UPDATE accounts SET messages_state = 'stopped' WHERE id = :accountId AND ${HELD_LEASE}`,
  ).run({ ...hold });
}

export interface MessagesOutcome {
  state: AccountRow["messages_state"];
  issue: ConnectorIssue | null;
  failures: number;
  /** 从头到尾读完整时，读到了什么时候。 */
  checkedAt: number | null;
  nextAt: number;
}

/** 期间重新登录过的账号已经安排了新的一次，这次的结果不能盖住它。 */
export function finishMessages(
  db: ConnectorsDb,
  hold: LeaseHold,
  account: AccountRow,
  outcome: MessagesOutcome,
): void {
  db.prepare(
    `UPDATE accounts SET messages_state = :state, messages_issue = :issue,
      messages_failures = :failures, next_messages_at = :nextAt,
      messages_checked_at = COALESCE(:checkedAt, messages_checked_at)
    WHERE id = :accountId AND state = 'signed-in' AND credential_revision = :revision
      AND ${HELD_LEASE}`,
  ).run({
    ...hold,
    revision: account.credential_revision,
    state: outcome.state,
    issue: outcome.issue ? JSON.stringify(outcome.issue) : null,
    failures: outcome.failures,
    checkedAt: outcome.checkedAt,
    nextAt: Math.round(outcome.nextAt),
  });
}

/** 平台要求等一等：看更早的对话时发现的，定时收取也要跟着等。文档同步不受影响。 */
export function holdMessages(
  db: ConnectorsDb,
  id: string,
  revision: number,
  issue: ConnectorIssue & { retryAt: number },
): void {
  db.prepare(
    `UPDATE accounts SET messages_state = 'stopped', messages_issue = :issue,
      next_messages_at = MAX(COALESCE(next_messages_at, 0), :retryAt)
    WHERE id = :id AND state = 'signed-in' AND credential_revision = :revision`,
  ).run({ id, revision, issue: JSON.stringify(issue), retryAt: Math.round(issue.retryAt) });
}

/** 收消息的授权恢复了：因为缺授权停下的马上再收，平台要求等的照样等。 */
export function resumeAuthorizedMessages(db: ConnectorsDb, id: string): void {
  const row = getAccount(db, id);
  const code = row && readMessagesIssue(row)?.code;
  if (code === "permission-missing" || code === "blocked-by-admin") resumeMessages(db, id);
}

/** 有人在看收件箱。可能不是负责收取的那个进程，所以写进库里。 */
export function markWatched(db: ConnectorsDb, now: number): void {
  db.prepare("UPDATE accounts SET watched_at = ? WHERE state = 'signed-in' AND paused = 0").run(
    now,
  );
}
