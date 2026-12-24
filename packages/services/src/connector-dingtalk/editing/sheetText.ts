import { type EditColumnType, parseLibraryDate } from "@mcode/shared";
import type { SheetCell, SheetRow } from "./sheetGrid.js";

/**
 * 在线表格的一格读回来有两样：显示的文字，和没有套用格式的原值。这里认出数字和日期，比较两格。
 * 显示的可能四舍五入过，也可能藏着时间，所以平台给了原值就只听原值。
 */

export const isNumber = (text: string) => /^[-+]?\d+(?:\.\d+)?$/u.test(text);
export const plainNumber = (value: number) =>
  isNumber(String(value)) ? String(value) : value.toFixed(20).replace(/\.?0+$/u, "");

/** 平台存的是数时的那个数。是文字、以 0 开头的编号，或平台没有给原值时为 null。 */
export function storedNumber(raw: string | null): number | null {
  const isStored = /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:E[-+]?\d+)?$/iu.test(raw ?? "");
  return isStored ? Number(raw) : null;
}

/** 显示的数：去掉千分位、货币符号，百分数换成小数；digits 是显示到小数点后第几位。 */
export function numberOf(shown: string): { value: number; digits: number } | null {
  const plain = shown.normalize("NFKC").replaceAll(/[,\s¥￥$元]/gu, "");
  const match = /^([-+]?\d+(?:\.(\d+))?)(%?)$/u.exec(plain);
  if (!match) return null;
  const digits = match[2]?.length ?? 0;
  return match[3]
    ? { value: Number(match[1]) / 100, digits: digits + 2 }
    : { value: Number(match[1]), digits };
}

/** 平台按 15 位有效数字存。 */
const isEqual = (left: number, right: number) =>
  Math.abs(left - right) <= Math.max(Math.abs(left), Math.abs(right)) * 1e-14;

const DATE = /^(\d{4})\s*([-/.]|年)\s*(\d{1,2})\s*([-/.]|月)\s*(\d{1,2})(\s*日)?/u;
const CLOCK = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/u;

/** 平台把日期存成天数，从 1899 年 12 月 30 日数起，小数是这一天过了多少。 */
const DAY_ZERO = Date.UTC(1899, 11, 30);
const DAY_SECONDS = 86_400;

export interface SheetDate {
  /** YYYY-MM-DD。 */
  day: string;
  /** 平台的天数，带上显示出来的时间。 */
  serial: number;
}

/** 写成完整年月日的日期。 */
export function dateOf(shown: string): SheetDate | null {
  if (!DATE.test(shown.trim())) return null;
  const date = parseLibraryDate(shown);
  if (!date || date.from !== date.to) return null;
  const [, hours = "0", minutes = "0", seconds = "0"] = CLOCK.exec(shown) ?? [];
  const clock = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  const days = (Date.parse(date.from) - DAY_ZERO) / 1000 / DAY_SECONDS;
  return { day: date.from, serial: days + clock / DAY_SECONDS };
}

/** 天数写成日期，正好 0 点的不写时间。 */
export function dateText(serial: number): string {
  const iso = new Date(DAY_ZERO + Math.round(serial * DAY_SECONDS) * 1000).toISOString();
  const [day, clock] = [iso.slice(0, 10), iso.slice(11, 19)];
  if (clock === "00:00:00") return day;
  return `${day} ${clock.endsWith(":00") ? clock.slice(0, 5) : clock}`;
}

export const isDate = (date: string) =>
  dateOf(date)?.day === date.slice(0, 10) && /^.{10}(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/u.test(date);

/** “12月20日”“10:30”这样只显示一部分的日期。 */
const PART_OF_DATE = /[年月日时分]|\d\s*[-/:]\s*\d/u;

/** 公式的 raw 是公式本身，算出来的值只有显示的样子。 */
const rawOf = ({ raw, formula }: SheetCell) => (formula ? null : raw);

/** 这一格是哪一刻；不是日期的为 null。显示的和原值对不上时，原值不是天数，听显示的。 */
export function momentOf(cell: SheetCell): number | null {
  const { shown } = cell;
  const date = dateOf(shown);
  const stored = storedNumber(rawOf(cell));
  if (stored === null) return date && date.serial;
  if (!date) return PART_OF_DATE.test(shown) ? stored : null;
  return Math.floor(stored) === Math.floor(date.serial) ? stored : date.serial;
}

function amountOf(cell: SheetCell): number | null {
  const raw = rawOf(cell);
  return raw === null ? (numberOf(cell.shown)?.value ?? null) : storedNumber(raw);
}

/** 两格的先后；不都是日期，也不都是数的，比不出来。 */
export function compareCells(left: SheetCell, right: SheetCell): number | null {
  const [from, to] = [momentOf(left), momentOf(right)];
  if (from !== null && to !== null)
    return Math.round(from * DAY_SECONDS) - Math.round(to * DAY_SECONDS);
  const [a, b] = [amountOf(left), amountOf(right)];
  if (a === null || b === null) return null;
  return isEqual(a, b) ? 0 : a - b;
}

/** 写出来的一个值，没有原值。 */
export const writtenCell = (text: string): SheetCell => ({
  shown: text,
  raw: null,
  formula: false,
});

/** 这一格现在是不是要写的值；换了显示格式也算，差一点点的数不算。 */
export function holdsValue(text: string, cell: SheetCell): boolean {
  const { shown, raw } = cell;
  const isSame = [shown, raw ?? shown].some((now) => plainText(now) === plainText(text));
  const [wanted, stored] = [numberOf(text), storedNumber(raw)];
  if (dateOf(text) && momentOf(cell) !== null) return compareCells(writtenCell(text), cell) === 0;
  if (!wanted) return isSame;
  // 2.6 显示成“3”，要写的又正好是 3 时，看起来一样，其实不同。
  if (stored !== null) return isEqual(stored, wanted.value);
  if (raw !== null) return isSame;
  const now = numberOf(shown);
  // 只有平台没有给原值时，才按显示的位数放宽。
  return now !== null && Math.abs(wanted.value - now.value) <= 0.5 * 10 ** -now.digits + 1e-12;
}

export const plainText = (text: string) => text.replaceAll("\r\n", "\n").trim();

/** 照着同一列别的日期的写法：分隔符和要不要补 0。平台当成文字存下时，看起来也和别的一样。 */
export function dateLike(date: string, sample: string | null): string {
  const match = sample === null ? null : DATE.exec(sample.trim());
  if (!match) return date;
  const [year, month, day] = date.slice(0, 10).split("-") as [string, string, string];
  const padded = match[3]!.length === 2 && (match[2] === "-" || Number(match[3]) < 10);
  const plain = (part: string) => (padded ? part : String(Number(part)));
  return `${year}${match[2]}${plain(month)}${match[4]}${plain(day)}${match[6]?.trim() ?? ""}${date.slice(10)}`;
}

/** 这一列大多数格子是哪一种。编号、手机号看起来是数字，但不能当成数。 */
export function typeOfColumn(rows: readonly SheetRow[], index: number): EditColumnType {
  const counts = new Map<EditColumnType, number>();
  for (const { cells } of rows) {
    const cell = cells[index];
    if (!cell?.shown.trim()) continue;
    const type = typeOfCell(cell);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const [most] = [...counts].toSorted(([, left], [, right]) => right - left);
  return most?.[0] ?? "text";
}

function typeOfCell(cell: SheetCell): EditColumnType {
  const shown = cell.shown.trim();
  if (/^(?:true|false)$/iu.test(shown)) return "flag";
  if (momentOf(cell) !== null) return "date";
  if (/^(?:0\d|\d{11,}$)/u.test(shown)) return "text";
  return numberOf(shown) || storedNumber(cell.raw) !== null ? "number" : "text";
}

/** 日期列里随便一格，照着它的样子写。 */
export function dateSample(rows: readonly SheetRow[], index: number): string | null {
  return rows.find(({ cells }) => dateOf(cells[index]?.shown ?? ""))?.cells[index]?.shown ?? null;
}
