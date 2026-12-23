import type { InboxDb } from "./database.js";
import { readSettings } from "./settingsStore.js";

/** 每天请求模型的次数，按本机日期算。 */
export function requestsToday(db: InboxDb, now: number): number {
  const row = db.prepare("SELECT count FROM model_requests WHERE day = ?").get(localDay(now)) as
    | { count: number }
    | undefined;
  return row?.count ?? 0;
}

export function dailyLimitReached(db: InboxDb, now: number): boolean {
  return requestsToday(db, now) >= readSettings(db).dailyRequestLimit;
}

/** 先占一次再发请求，几个进程加起来也不会超过上限。返回 false 时不能发。 */
export function takeRequest(db: InboxDb, now: number): boolean {
  if (dailyLimitReached(db, now)) return false;
  db.prepare(
    `INSERT INTO model_requests (day, count) VALUES (?, 1)
    ON CONFLICT (day) DO UPDATE SET count = count + 1`,
  ).run(localDay(now));
  return true;
}

/** YYYY-MM-DD。 */
export function localDay(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 从 now 所在的那天算起，第几天的几点。用日历算，夏令时切换那天不是 24 小时。 */
export function localTime(now: number, days: number, hour: number): number {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return date.setHours(hour, 0, 0, 0);
}
