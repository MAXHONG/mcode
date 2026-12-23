import type { ConnectorIssue } from "@mcode/shared";
import { type AccountRow, BUDGET_DETAIL, isThrottled, readIssue } from "./accountStore.js";

const MAX_BACKOFF_MINUTES = 30;
/** 平台说额度用完、又没说什么时候恢复时，隔这么久看一次。 */
const QUOTA_RETRY_MINUTES = 6 * 60;
const DAY_MS = 24 * 60 * 60_000;
/** 额度最长按月恢复；平台返回的时间更离谱时按这个算。 */
const MAX_RETRY_MS = 32 * DAY_MS;

export function trustedRetryAt(retryAt: number, now: number): number {
  return Number.isFinite(retryAt) ? Math.min(Math.max(retryAt, now), now + MAX_RETRY_MS) : now;
}

/** 现在该不该同步。平台要求等的时间没到时，用户点“立即同步”也不提前。 */
export function isSyncDue(row: AccountRow, now: number): boolean {
  const issue = readIssue(row);
  // 用户自己设的上限只管定时同步，点了就照做。
  const byPlatform = issue && isThrottled(issue) && issue.detail !== BUDGET_DETAIL;
  if (byPlatform && (issue.retryAt ?? 0) > now) return false;
  return row.sync_requested_at !== null || row.next_sync_at === null || row.next_sync_at <= now;
}

export interface NextSyncInput {
  now: number;
  minuteMs: number;
  intervalMinutes: number;
  /** 账号级的问题；为 null 时按正常间隔。 */
  issue: ConnectorIssue | null;
  /** 连续失败的次数，包括这一次；0 表示这次正常。 */
  failures: number;
  /** 用户设的本月上限、已用次数和一次完整同步大约用多少次。 */
  budget: { limit: number; used: number; perSync: number } | null;
}

export function nextSyncAt(input: NextSyncInput): number {
  const { now, minuteMs, issue, failures } = input;
  const interval = input.intervalMinutes * minuteMs;
  if (issue && isThrottled(issue)) {
    const at = issue.retryAt ?? now + QUOTA_RETRY_MINUTES * minuteMs;
    if (issue.retryAt || issue.code === "quota-exceeded") return at + Math.random() * minuteMs;
  }
  if (failures > 0) {
    const backoff = Math.min(MAX_BACKOFF_MINUTES, 2 ** Math.min(failures - 1, 10)) * minuteMs;
    return now + Math.min(backoff, interval) * jitter();
  }
  return now + Math.max(interval, budgetInterval(input)) * jitter();
}

/** 剩下的次数平摊到本月剩余时间，够不着正常间隔时就放慢。 */
function budgetInterval({ budget, now }: NextSyncInput): number {
  if (!budget || budget.perSync <= 0) return 0;
  const runs = Math.floor((budget.limit - budget.used) / budget.perSync);
  const left = nextMonthAt(now) - now;
  return runs < 1 ? left : left / runs;
}

export function nextMonthAt(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
}

/** 前后错开一成，避免所有人都在整点请求。 */
function jitter(): number {
  return 0.9 + Math.random() * 0.2;
}
