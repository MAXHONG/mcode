import { localDay } from "./modelRequests.js";
import { normalizeForSearch } from "./searchText.js";

/**
 * 期限只能来自原话：模型给出日期和写期限的那几个字，这里再核对一遍。说法有歧义时几种理解都算，
 * 例如 28 号说的“5号”；认不出来的一律当作没有期限，宁可少写，不能写错。
 */

/** 不从一个数的中间开始认，“15号”里没有“5号”。 */
const NUMBER = String.raw`(?:(?<!\d)\d{1,2}|(?<![一二两三四五六七八九十])[一二两三四五六七八九十]{1,3})`;
const DAY_MS = 24 * 60 * 60_000;
const RECENT_DAYS = 60;
const DIGITS = "零一二三四五六七八九";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAMES =
  "(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const MONTH_NAMES = `(${MONTHS.join("|")})[a-z]*\\.?`;

/** 相对说话那天的第几天。 */
const RELATIVE_DAYS: ReadonlyArray<readonly [RegExp, number]> = [
  [/今[天日晚早]|今儿|\b(?:today|tonight)\b/u, 0],
  [/明[天日晚早]|明儿|\btomorrow\b/u, 1],
  [/(?<!大)后天|\bday after tomorrow\b/u, 2],
  [/大后天/u, 3],
];

export function confirmedDue(
  due: string | null,
  words: string | null,
  messages: ReadonlyArray<{ text: string; sent_at: number }>,
): string | null {
  if (!due || !words) return null;
  const quoted = normalizeForSearch(words);
  if (!quoted) return null;
  const found = messages.some(
    (message) =>
      normalizeForSearch(message.text).includes(quoted) &&
      mentionedDays(words, message.sent_at).has(due),
  );
  return found ? due : null;
}

/** 这几个字可能指的日期，YYYY-MM-DD。 */
export function mentionedDays(words: string, sentAt: number): ReadonlySet<string> {
  const text = words.normalize("NFKC").toLowerCase();
  const sent = new Date(sentAt);
  const [year, month, day] = [sent.getFullYear(), sent.getMonth() + 1, sent.getDate()];
  const days = new Set<string>();
  const add = (y: number, m: number, d: number) => {
    const date = new Date(y, m - 1, d);
    // 2 月 30 日会被算成 3 月，不能当真。
    if (date.getMonth() === (m - 1) % 12 && date.getDate() === d) days.add(localDay(+date));
  };
  const addAfter = (count: number) => days.add(localDay(+new Date(year, month - 1, day + count)));
  // 没写年份时指最近的那次：刚过去不久的可能是催办，更早的只会是明年。
  const addMonthDay = (m: number, d: number) => {
    if (m < 1 || m > 12) return;
    const passedDays = (+new Date(year, month - 1, day) - +new Date(year, m - 1, d)) / DAY_MS;
    if (passedDays < RECENT_DAYS) add(year, m, d);
    if (passedDays > 0) add(year + 1, m, d);
  };
  const addMonthEnd = (m: number) => days.add(localDay(+new Date(year, m, 0)));

  for (const [y, m, d] of numbersIn(text, /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/gu))
    if (m! >= 1 && m! <= 12) add(y!, m!, d!);
  for (const [m, d] of numbersIn(
    text,
    new RegExp(`(?<!\\d\\s*年\\s*)(${NUMBER})\\s*月\\s*(${NUMBER})`, "gu"),
  ))
    addMonthDay(m!, d!);
  for (const [m, d] of numbersIn(text, /(?<![\d./-])(\d{1,2})\s*[-/.]\s*(\d{1,2})(?![\d./-])/gu))
    addMonthDay(m!, d!);
  for (const [d] of numbersIn(text, new RegExp(`下个?月\\s*(${NUMBER})\\s*[号日]`, "gu")))
    add(year, month + 1, d!);
  for (const [d] of numbersIn(
    text,
    new RegExp(`(?<!月\\s*|周|星期|礼拜)(${NUMBER})\\s*[号日]`, "gu"),
  )) {
    add(year, month, d!);
    if (d! < day) add(year, month + 1, d!);
  }

  for (const [pattern, count] of RELATIVE_DAYS) if (pattern.test(text)) addAfter(count);
  for (const [count] of numbersIn(text, new RegExp(`(${NUMBER})\\s*[天日][之以]?[内后]`, "gu")))
    addAfter(count!);
  for (const [count] of numbersIn(text, /\b(?:in|within)\s+(\d{1,2})\s+days?\b/gu))
    addAfter(count!);
  for (const [count] of numbersIn(text, new RegExp(`(${NUMBER})\\s*个?工作日`, "gu")))
    days.add(localDay(+afterWorkdays(new Date(year, month - 1, day), count!)));
  for (const [count] of numbersIn(
    text,
    new RegExp(`(${NUMBER})\\s*个?(?:周|星期|礼拜)[之以]?[内后]`, "gu"),
  ))
    addAfter(count! * 7);

  for (const [, next, m] of text.matchAll(
    new RegExp(`(?:(下)个?|本|这个?|(${NUMBER})\\s*)?月[底末]`, "gu"),
  )) {
    const named = m ? toNumber(m) : month + (next ? 1 : 0);
    addMonthEnd(m && named < month ? named + 12 : named);
  }
  if (/\bend of (?:the |this )?month\b/u.test(text)) addMonthEnd(month);
  if (/年[底末前]/u.test(text)) add(year, 12, 31);

  addWeekdays(text, (sent.getDay() + 6) % 7, addAfter);
  for (const match of text.matchAll(new RegExp(`\\b${MONTH_NAMES}\\s+(\\d{1,2})\\b`, "gu")))
    addMonthDay(MONTHS.indexOf(match[1]!) + 1, Number(match[2]));
  for (const match of text.matchAll(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_NAMES}(?![a-z])`, "gu"),
  ))
    addMonthDay(MONTHS.indexOf(match[2]!) + 1, Number(match[1]));
  // “周五下班前”说的是周五；没有说哪天的才是当天。
  if (days.size === 0 && /当天|下班[之以]?前|\b(?:eod|cob)\b/u.test(text)) addAfter(0);
  return days;
}

/** today 是说话那天，周一为 0。没说哪一周的，指最近的一个；当天说的也可能指下周。 */
function addWeekdays(text: string, today: number, addAfter: (count: number) => void): void {
  const addWeekday = (weekday: number, week: number | null) => {
    if (week !== null) return addAfter(weekday - today + week * 7);
    addAfter(weekday - today + (weekday < today ? 7 : 0));
    if (weekday === today) addAfter(7);
  };
  const weekOf = (prefix: string | undefined): number | null => {
    if (!prefix) return null;
    return prefix.startsWith("下下") ? 2 : prefix.startsWith("下") || prefix === "next" ? 1 : 0;
  };
  const which = String.raw`(下下个?|下个?|本|这个?)?`;
  for (const [, prefix, name] of text.matchAll(
    new RegExp(`(?<!上个?)${which}(?:周|星期|礼拜)([一二三四五六日天1-7])`, "gu"),
  ))
    addWeekday(weekdayOf(name!), weekOf(prefix));
  for (const [, prefix] of text.matchAll(new RegExp(`(?<!上个?)${which}周末`, "gu")))
    for (const weekday of [5, 6]) addWeekday(weekday, weekOf(prefix));
  // “这周内”“下周之内”：最晚到周五或周日，两种都说得通。
  for (const [, prefix] of text.matchAll(/(下|本|这)个?(?:周|星期|礼拜)[之以]?内/gu))
    for (const weekday of [4, 6]) addWeekday(weekday, weekOf(prefix));
  for (const [, prefix, name] of text.matchAll(
    new RegExp(`\\b(?:(next|this)\\s+)?${DAY_NAMES}\\b`, "gu"),
  ))
    addWeekday(DAYS.indexOf(name!.slice(0, 3)), weekOf(prefix));
}

function weekdayOf(name: string): number {
  if (/\d/u.test(name)) return Number(name) - 1;
  return name === "日" || name === "天" ? 6 : DIGITS.indexOf(name) - 1;
}

function afterWorkdays(from: Date, count: number): Date {
  const date = new Date(from);
  for (let left = count; left > 0; ) {
    date.setDate(date.getDate() + 1);
    if (date.getDay() !== 0 && date.getDay() !== 6) left -= 1;
  }
  return date;
}

function numbersIn(text: string, pattern: RegExp): number[][] {
  return [...text.matchAll(pattern)].map((match) => match.slice(1).map((part) => toNumber(part)));
}

/** 到九十九为止，日期用不到更大的。 */
function toNumber(text: string): number {
  if (/^\d+$/u.test(text)) return Number(text);
  const digit = (char: string) => DIGITS.indexOf(char === "两" ? "二" : char);
  const ten = text.indexOf("十");
  if (ten < 0) return digit(text[0]!);
  const tens = ten === 0 ? 1 : digit(text[0]!);
  return tens * 10 + (ten + 1 < text.length ? digit(text[ten + 1]!) : 0);
}
