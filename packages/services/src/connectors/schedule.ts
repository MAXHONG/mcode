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
/** 额度用完时最远会安排到什么时候；时间会随机错开一点，核对“是不是远得不合理”时留出余地。 */
export const LONGEST_WAIT_MS = 36 * DAY_MS;

/** 正常情况下多久列一次目录；说明卡和安排同步用同一个数。 */
export function syncIntervalMinutes(descriptor: ConnectorDescriptor): number {
  return descriptor.syncIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
}

export function trustedRetryAt(
  { code, retryAt }: ConnectorIssue & { retryAt: number },
  now: number,
): number {
  const longest = code === "quota-exceeded" ? MAX_QUOTA_MS : MAX_LIMITED_MS;
  return Number.isFinite(retryAt) ? Math.min(Math.max(retryAt, now), now + longest) : now;
}

/** 平台限流、要求等到的时间。这之前用户点“立即同步”、打开收件箱都不提前，再请求只会等得更久。 */
export function rateLimitedUntil(issue: ConnectorIssue | null, now: number): number | null {
  if (issue?.code !== "rate-limited" || issue.retryAt === undefined) return null;
  return issue.retryAt > now && issue.retryAt <= now + MAX_LIMITED_MS ? issue.retryAt : null;
}

/** 用户点了同步或加了来源，负责的进程马上会开始。限流期间要等到时间，不算。 */
export function isSyncRequested(
  row: Pick<AccountRow, "issue" | "sync_requested_at">,
  now: number,
): boolean {
  return row.sync_requested_at !== null && rateLimitedUntil(readIssue(row), now) === null;
}

/**
 * 现在该不该同步。intervalMs 是这个连接器正常的同步间隔。电脑时间曾经快很多、后来改对了时，以前
 * 安排的时间会远在将来，超出合理范围的当作到期，不能一直等下去。
 */
export function isSyncDue(row: AccountRow, now: number, intervalMs: number): boolean {
  const issue = readIssue(row);
  if (rateLimitedUntil(issue, now) !== null) return false;
  // 额度用完时，用户点了就试一次：可能刚加了额度，恢复时间也可能是我们估的。
  if (row.sync_requested_at !== null || row.next_sync_at === null) return true;
  // 限流、额度和用户设的上限都会把间隔拉长，最长到下个月。
  const stretched = row.monthly_budget !== null || (issue !== null && isThrottled(issue));
  const longest = stretched ? LONGEST_WAIT_MS : 2 * intervalMs;
  return row.next_sync_at <= now || row.next_sync_at > now + longest;
}

/**
 * 用户给后台设的本月上限用完了：不再定时同步、定时收消息和自动整理；打开原文、回答问题、
 * 用户点名的和用户正在看的收件箱不受影响。
 */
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
  const { now, minuteMs, intervalMs: interval, failures } = input;
  const allowedAt = throttledUntil(input);
  if (allowedAt !== null) return allowedAt;
  if (failures > 0) return now + Math.min(backoffMinutes(failures) * minuteMs, interval) * jitter();
  return now + Math.max(interval, budgetInterval(input)) * jitter();
}

/** 收消息平时一两分钟就有一次，失败后的等待因此可以比正常间隔长。 */
export function nextMessagesAt(
  input: Pick<NextSyncInput, "now" | "minuteMs" | "issue" | "failures"> & { intervalMs: number },
): number {
  const { now, minuteMs, failures } = input;
  const wait = failures > 0 ? backoffMinutes(failures) * minuteMs : input.intervalMs;
  return throttledUntil(input) ?? now + wait * jitter();
}

/** 知道要等多久，或额度用完时，什么时候可以再试。 */
function throttledUntil(input: Pick<NextSyncInput, "now" | "minuteMs" | "issue">): number | null {
  const { now, minuteMs, issue } = input;
  if (!issue || !isThrottled(issue)) return null;
  if (!issue.retryAt && issue.code !== "quota-exceeded") return null;
  return (issue.retryAt ?? now + QUOTA_RETRY_MINUTES * minuteMs) + Math.random() * minuteMs;
}

/** 连续失败第几次就等多少分钟：1、2、4……最长 30。 */
export function backoffMinutes(failures: number): number {
  return Math.min(MAX_BACKOFF_MINUTES, 2 ** Math.min(failures - 1, 10));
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
