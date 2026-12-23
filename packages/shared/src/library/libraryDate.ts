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

function parseSingle(text: string): { from: string; to: string } | null {
  const withoutTime = text.trim().replace(/[T\s]\d{1,2}:\d{2}.*$/u, "");
  const match = DATE_PATTERN.exec(withoutTime);
  if (!match) return null;
  return rangeOf(
    Number(match[1]),
    match[2] === undefined ? undefined : Number(match[2]),
    match[3] === undefined ? undefined : Number(match[3]),
  );
}

/**
 * 把“2026-11-05”“2026年11月”“2026-11-01 至 2026-11-07”换成可比较的闭区间。
 * 缺少年份或无法识别时返回 null，不猜。
 */
export function parseLibraryDate(input: string | null | undefined): LibraryDate | null {
  const text = input?.trim();
  if (!text) return null;
  const single = parseSingle(text);
  if (single) return { ...single, text };
  const parts = text.split(/\s*(?:~|～|至|到|—|–|\/(?=\d{4}))\s*|\s+-\s+/u);
  if (parts.length !== 2) return null;
  const start = parseSingle(parts[0]!);
  const end = parseSingle(parts[1]!);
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
