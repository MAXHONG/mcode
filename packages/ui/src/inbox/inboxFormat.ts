import { useMemo } from "react";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

const DAY_MS = 86_400_000;

function startOfDay(timestamp: number): number {
  return new Date(timestamp).setHours(0, 0, 0, 0);
}

/** 两个时刻相差几个自然日；夏令时那天不足 24 小时，因此四舍五入。 */
function daysBetween(from: number, to: number): number {
  return Math.round((startOfDay(to) - startOfDay(from)) / DAY_MS);
}

export interface InboxFormats {
  count(value: number): string;
  /** 时分。 */
  clock(timestamp: number): string;
  /** 列表里用：当天写时分，昨天写“昨天”，更早写日期。 */
  brief(timestamp: number): string;
  /** 当天写时分，其他日期带月日。 */
  moment(timestamp: number): string;
  /** 对话里分隔日期用。 */
  day(timestamp: number): string;
  /** 待办的期限；overdue 表示已经过了。 */
  due(date: string): { text: string; overdue: boolean };
  range(from: number, to: number): string;
}

export function useInboxFormats(): InboxFormats {
  const { intl, locale } = useMcodeIntl();
  return useMemo(() => {
    const number = new Intl.NumberFormat(locale);
    const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
    const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    const fullDate = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    const weekday = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      weekday: "short",
    });
    const dateTime = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    /** 今天、昨天、明天用词，其他返回 null。 */
    const near = (timestamp: number) => {
      const days = daysBetween(Date.now(), timestamp);
      if (days === 0) return intl.formatMessage({ id: "inbox.time.today" });
      if (days === -1) return intl.formatMessage({ id: "inbox.time.yesterday" });
      return days === 1 ? intl.formatMessage({ id: "inbox.time.tomorrow" }) : null;
    };
    const calendar = (timestamp: number) =>
      new Date(timestamp).getFullYear() === new Date().getFullYear()
        ? date.format(timestamp)
        : fullDate.format(timestamp);
    const isToday = (timestamp: number) => daysBetween(Date.now(), timestamp) === 0;
    const moment = (timestamp: number) =>
      isToday(timestamp) ? clock.format(timestamp) : dateTime.format(timestamp);
    return {
      count: (value) => number.format(value),
      clock: (timestamp) => clock.format(timestamp),
      brief: (timestamp) =>
        isToday(timestamp) ? clock.format(timestamp) : (near(timestamp) ?? calendar(timestamp)),
      moment,
      day: (timestamp) => near(timestamp) ?? weekday.format(timestamp),
      due: (value) => {
        // 只有日期，没有时区：按本机的那一天理解。
        const timestamp = new Date(`${value}T00:00:00`).getTime();
        if (Number.isNaN(timestamp)) return { text: value, overdue: false };
        return {
          text: near(timestamp) ?? calendar(timestamp),
          overdue: daysBetween(Date.now(), timestamp) < 0,
        };
      },
      range: (from, to) => {
        // to 不含：到第二天零点为止的，写前一天。
        const last = to - 1;
        if (daysBetween(from, last) === 0) return near(from) ?? calendar(from);
        return `${calendar(from)} – ${calendar(last)}`;
      },
    };
  }, [intl, locale]);
}
