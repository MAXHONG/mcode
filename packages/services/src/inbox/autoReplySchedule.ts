import type { InboxAutoReplySchedule } from "@mcode/shared";

const WEEKDAYS: readonly string[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * 现在在不在时间段里，含 from，不含 to。比较的是规则所在时区墙上的钟，所以换夏令时那天
 * 和用户看到的时间一致：跳过的那一小时没有，重复的那一小时算两遍。
 */
export function isWithinSchedule(schedule: InboxAutoReplySchedule, at: number): boolean {
  if (schedule.kind === "always") return true;
  const { days, from, to, timeZone } = schedule;
  const { day, time } = wallClock(at, timeZone);
  if (from < to) return days.includes(day) && time >= from && time < to;
  // 跨过零点的，零点以后那一段属于前一天。
  return time >= from ? days.includes(day) : time < to && days.includes((day + 6) % 7);
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** time 写成 HH:MM，和规则里的一样，可以直接按文字比较。 */
function wallClock(at: number, timeZone: string): { day: number; time: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(part("weekday")), time: `${part("hour")}:${part("minute")}` };
}
