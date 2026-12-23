const HOUR_MS = 3_600_000;

export type SnoozeChoice = "hour" | "evening" | "tomorrow" | "monday";

/** 稍后处理的几个时间，按本机时区。今天剩得不多时不给“今天晚些时候”，周日的“下周一”就是明天，也不重复给。 */
export function snoozeTimes(now: number): Array<{ choice: SnoozeChoice; until: number }> {
  const at = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return date.setHours(hour, 0, 0, 0);
  };
  const untilMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const evening = at(0, 18);
  return [
    { choice: "hour", until: now + HOUR_MS },
    ...(evening - now > 2 * HOUR_MS ? [{ choice: "evening" as const, until: evening }] : []),
    { choice: "tomorrow", until: at(1, 9) },
    ...(untilMonday > 1 ? [{ choice: "monday" as const, until: at(untilMonday, 9) }] : []),
  ];
}
