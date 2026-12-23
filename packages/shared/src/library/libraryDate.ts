import type { LibraryDate } from "./contract.js";

const pad = (value: number) => String(value).padStart(2, "0");

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function rangeOf(year: number, month?: number, day?: number): { from: string; to: string } | null {
  if (year < 1900 || year > 2200) return null;
  if (month === undefined) return { from: `${year}-01-01`, to: `${year}-12-31` };
  if (month < 1 || month > 12) return null;
  const last = lastDayOfMonth(year, month);
  if (day === undefined)
    return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
  if (day < 1 || day > last) return null;
  const exact = `${year}-${pad(month)}-${pad(day)}`;
  return { from: exact, to: exact };
}

const DATE_PATTERN =
  /^(\d{4})(?:\s*(?:[-/.]|年)\s*(\d{1,2})(?:\s*(?:[-/.]|月)\s*(\d{1,2})\s*日?)?)?\s*[年月日]?$/u;

const TIME = String.raw`\d{1,2}[:：]\d{2}(?:[:：]\d{2}(?:\.\d+)?)?(?:\s*(?:Z|[AP]M|[+-]\d{2}:?\d{2}))?`;
/** 日期后面的时间，或同一天里的起止时间；后面还有别的日期时不匹配，留给起止拆分处理。 */
const TRAILING_TIME = new RegExp(
  String.raw`(?:T|\s|(?<=日))\s*${TIME}(?:\s*(?:-|~|～|至|到|—|–)\s*${TIME})?[^\d至到~～]*$`,
  "iu",
);

/** 时间后面还有说明或“次日”，又没有第二个日期时，按开始那一天算。 */
const DAY_THEN_TIME =
  /^(\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}(?:\s*日)?)(?:T|\s|(?<=日))\s*\d{1,2}[:：]\d{2}(?!.*(?:\d{4}\s*[-/.年]|\d{1,2}\s*[-/.月]\s*\d{1,2}(?!\d*[:：]))).*$/u;
/** “2026年1-3月”是三个月，不是 1 月 3 日。 */
const MONTH_SPAN = /^(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*月)?\s*-\s*(\d{1,2})\s*月份?$/u;

function parseMonthSpan(text: string): { from: string; to: string } | null {
  const [, year, first, last] = MONTH_SPAN.exec(text) ?? [];
  const start = first === undefined ? null : rangeOf(Number(year), Number(first));
  const end = start && rangeOf(Number(year), Number(last));
  return start && end ? { from: start.from, to: end.to } : null;
}

function parseSingle(text: string): { from: string; to: string } | null {
  const withoutTime = text.trim().replace(TRAILING_TIME, "");
  const match = DATE_PATTERN.exec(withoutTime);
  if (!match) return null;
  return rangeOf(
    Number(match[1]),
    match[2] === undefined ? undefined : Number(match[2]),
    match[3] === undefined ? undefined : Number(match[3]),
  );
}

/** 起止日期的后一半常省略与前一半相同的年份或月份，例如“2026年11月1日至7日”“2026-11-05～11-07”。 */
function parseRangeEnd(
  text: string,
  start: { from: string; to: string },
): { from: string; to: string } | null {
  const full = parseSingle(text);
  if (full) return full;
  const match = /^(?:(\d{1,2})\s*[-/.月]\s*)?(?:(\d{1,2})\s*日?)?$/u.exec(
    text.trim().replace(TRAILING_TIME, ""),
  );
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const [year, month] = start.from.split("-").map(Number) as [number, number];
  // 开始只写到月时，后面单独一个数是月份：“2026-10～12”。
  if (start.from !== start.to && match[1] === undefined) return rangeOf(year, Number(match[2]));
  return rangeOf(
    year,
    match[1] === undefined ? month : Number(match[1]),
    match[2] === undefined ? undefined : Number(match[2]),
  );
}

/**
 * 把“2026-11-05”“2026年11月”“2026-11-01 至 2026-11-07”换成可比较的闭区间。
 * 缺少年份或无法识别时返回 null，不猜。
 */
export function parseLibraryDate(input: string | null | undefined): LibraryDate | null {
  const text = input?.trim();
  if (!text) return null;
  if (MONTH_SPAN.test(text)) {
    const months = parseMonthSpan(text);
    return months && months.from <= months.to ? { ...months, text } : null;
  }
  const single = parseSingle(text) ?? parseSingle(text.replace(DAY_THEN_TIME, "$1"));
  if (single) return { ...single, text };
  const parts = text.split(
    /\s*(?:~|～|至|到|—|–|\/(?=\d{4}))\s*|\s+-\s+|-(?=\d{4}[-/.年])|(?<=日)-|(?<=月\s*\d{1,2})-(?=\d{1,2}\s*日)/u,
  );
  if (parts.length !== 2) return null;
  const start = parseSingle(parts[0]!);
  const end = start && parseRangeEnd(parts[1]!, start);
  if (!start || !end || start.from > end.to) return null;
  return { from: start.from, to: end.to, text };
}

/** 两个闭区间是否有交集；条件缺省的一端视为不限。 */
export function libraryDateOverlaps(
  date: Pick<LibraryDate, "from" | "to">,
  range: { from?: string | null; to?: string | null },
): boolean {
  return (!range.from || date.to >= range.from) && (!range.to || date.from <= range.to);
}
