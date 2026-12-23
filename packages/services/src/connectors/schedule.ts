import type { ConnectorDescriptor, ConnectorIssue } from "@mcode/shared";
import { type AccountRow, BUDGET_DETAIL, isThrottled, readIssue } from "./accountStore.js";

const MAX_BACKOFF_MINUTES = 30;
/** 平台说额度用完、又没说什么时候恢复时，隔这么久看一次。 */
const QUOTA_RETRY_MINUTES = 6 * 60;
const DEFAULT_INTERVAL_MINUTES = 60;
const DAY_MS = 24 * 60 * 60_000;
/** 平台返回的时间更离谱时按这个算：限流最多等一天，额度最长按月恢复。 */
const MAX_LIMITED_MS = DAY_MS;
const MAX_QUOTA_MS = 32 * DAY_MS;
/** 安排的时间会随机错开一点，核对“是不是远得不合理”时留出余地。 */
const LONGEST_WAIT_MS = 36 * DAY_MS;

/** 正常情况下多久列一次目录；说明卡和安排同步用同一个数。 */
export function syncIntervalMinutes(descriptor: ConnectorDescriptor): number {
  return descriptor.syncIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
}

export function trustedRetryAt(
  { code, retryAt }: ConnectorIssue & { retryAt: number },
  now: number,
): number {
  const longest = code === "rate-limited" ? MAX_LIMITED_MS : MAX_QUOTA_MS;
  return Number.isFinite(retryAt) ? Math.min(Math.max(retryAt, now), now + longest) : now;
}

/** 平台限流、要求等到的时间。这之前用户点“立即同步”也不提前，再请求只会等得更久。 */
export function rateLimitedUntil(row: Pick<AccountRow, "issue">, now: number): number | null {
  const issue = readIssue(row);
  if (issue?.code !== "rate-limited" || issue.retryAt === undefined) return null;
  return issue.retryAt > now && issue.retryAt <= now + MAX_LIMITED_MS ? issue.retryAt : null;
}

/** 用户点了同步或加了来源，负责的进程马上会开始。限流期间要等到时间，不算。 */
export function isSyncRequested(
  row: Pick<AccountRow, "issue" | "sync_requested_at">,
  now: number,
): boolean {
  return row.sync_requested_at !== null && rateLimitedUntil(row, now) === null;
}

/**
 * 现在该不该同步。intervalMs 是这个连接器正常的同步间隔。电脑时间曾经快很多、后来改对了时，以前
 * 安排的时间会远在将来，超出合理范围的当作到期，不能一直等下去。
 */
export function isSyncDue(row: AccountRow, now: number, intervalMs: number): boolean {
  if (rateLimitedUntil(row, now) !== null) return false;
  // 额度用完时，用户点了就试一次：可能刚加了额度，恢复时间也可能是我们估的。
  if (row.sync_requested_at !== null || row.next_sync_at === null) return true;
  const issue = readIssue(row);
  // 限流、额度和用户设的上限都会把间隔拉长，最长到下个月。
  const stretched = row.monthly_budget !== null || (issue !== null && isThrottled(issue));
  const longest = stretched ? LONGEST_WAIT_MS : 2 * intervalMs;
  return row.next_sync_at <= now || row.next_sync_at > now + longest;
}

/** 用户给后台设的本月上限用完了：不再定时同步和自动整理，打开原文、回答问题和用户点名的不受影响。 */
export function budgetIssue(
  row: Pick<AccountRow, "monthly_budget">,
  used: number,
  now: number,
): (ConnectorIssue & { retryAt: number }) | null {
  if (row.monthly_budget === null || used < row.monthly_budget) return null;
  return { code: "quota-exceeded", detail: BUDGET_DETAIL, retryAt: nextMonthAt(now) };
}

export interface NextSyncInput {
  now: number;
  minuteMs: number;
  intervalMs: number;
  /** 账号级的问题；为 null 时按正常间隔。 */
  issue: ConnectorIssue | null;
  /** 连续失败的次数，包括这一次；0 表示这次正常。 */
  failures: number;
  /** 用户设的本月上限、已用次数和一次完整同步大约用多少次。 */
  budget: { limit: number; used: number; perSync: number } | null;
}

export function nextSyncAt(input: NextSyncInput): number {
  const { now, minuteMs, intervalMs: interval, issue, failures } = input;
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

function nextMonthAt(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
}

/** 前后错开一成，避免所有人都在整点请求。 */
function jitter(): number {
  return 0.9 + Math.random() * 0.2;
}
