import type { EditColumnType, EditSkipReason } from "@mcode/shared";

/** 这一格写不了的原因。 */
export interface Unwritable {
  reason: EditSkipReason;
  expects?: EditColumnType;
}

export function isUnwritable(value: object): value is Unwritable {
  return "reason" in value;
}

export const invalid = (expects: EditColumnType): Unwritable => ({
  reason: "invalid-value",
  expects,
});

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/u;

/** 北京时间的日期换成毫秒；不存在的日子（2 月 30 日）为 null。 */
export function beijingTime(date: string): number | null {
  if (!DATE.test(date)) return null;
  const [day, clock = "00:00"] = date.split(" ");
  const time = Date.parse(`${day}T${clock}:00+08:00`);
  if (Number.isNaN(time)) return null;
  const back = new Date(time + 8 * 60 * 60_000).toISOString();
  return back.slice(0, 16) === `${day}T${clock}` ? time : null;
}

export function isWebLink(url: string): boolean {
  return URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol);
}
