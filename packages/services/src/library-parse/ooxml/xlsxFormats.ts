import { visitXml } from "./xml.js";
import type { ZipPackage } from "./zipPackage.js";

/** 数字单元格的显示方式；其余格式按原数字输出。 */
export type NumberDisplay =
  /** date 是否同时带时间。 */
  | { kind: "date" | "time" | "duration" | "percent"; withTime: boolean }
  /** 编号：数字按位填进 pattern 里的 0，其余字符原样保留。 */
  | { kind: "code"; pattern: ReadonlyArray<{ digit: boolean; text: string }> };

const DATE: NumberDisplay = { kind: "date", withTime: false };
const DATE_TIME: NumberDisplay = { kind: "date", withTime: true };
const TIME: NumberDisplay = { kind: "time", withTime: true };
const DURATION: NumberDisplay = { kind: "duration", withTime: true };
const PERCENT: NumberDisplay = { kind: "percent", withTime: false };

/** 内置编号不写在 styles.xml 里；27–36、50–58 是中日韩日期。 */
function builtinDisplay(id: number): NumberDisplay | null {
  if (id === 9 || id === 10) return PERCENT;
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36) return DATE;
  if (id >= 50 && id <= 58) return DATE;
  if (id === 22) return DATE_TIME;
  if (id === 46) return DURATION;
  if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || id === 45 || id === 47) return TIME;
  return null;
}

/** Excel 里不加引号也会原样显示的字符。 */
const PLAIN_LITERAL = /[-/:() ]/u;

/**
 * “000000”“"UIOC-"0000”“0\\-00\\-00”这类编号格式，用户看到和提问时用的是补零、加前缀后的写法。
 * 只有一个 0 的是普通整数，后面常跟“元”“人”等单位，照旧输出数字。
 */
function codeDisplay(code: string): NumberDisplay | null {
  const pattern: Array<{ digit: boolean; text: string }> = [];
  for (const [token] of code.matchAll(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]|[^]/gu)) {
    if (token === ";") break;
    if (/^(?:_.|\*.|\[.*\])$/su.test(token)) continue;
    if (token === "0") pattern.push({ digit: true, text: token });
    else if (token.length > 1) {
      pattern.push({ digit: false, text: token.replace(/^\\|^"|"$/gu, "") });
    } else if (PLAIN_LITERAL.test(token)) pattern.push({ digit: false, text: token });
    else return null;
  }
  const digits = pattern.filter((item) => item.digit).length;
  const prefix = pattern[0]?.digit ? "" : (pattern[0]?.text ?? "");
  return digits > 1 || (digits === 1 && /\p{L}-$|第$/u.test(prefix))
    ? { kind: "code", pattern }
    : null;
}

function formatCode(
  value: number,
  pattern: ReadonlyArray<{ digit: boolean; text: string }>,
): string {
  const places = pattern.filter((item) => item.digit).length;
  const digits = String(value).padStart(places, "0");
  // 位数比格式多时，多出来的都写在第一个 0 的位置。
  let next = digits.length - places;
  let first = true;
  return pattern
    .map((item) => {
      if (!item.digit) return item.text;
      const text = first ? digits.slice(0, next + 1) : digits[next]!;
      first = false;
      next += 1;
      return text;
    })
    .join("");
}

/** 判断自定义格式：先去掉引号内文字、转义字符和 [$-804] 这类区域标记，只看第一节。 */
export function customDisplay(code: string): NumberDisplay | null {
  const [section = ""] = code.replace(/"[^"]*"|\\.|_.|\*./gu, "").split(";");
  if (/\[(?:h+|m+|s+)\]/iu.test(section)) return DURATION;
  const tokens = section.replace(/\[[^\]]*\]|AM\/PM|A\/P|上午\/下午|General/giu, "");
  if (tokens.includes("%")) return PERCENT;
  // 有数字占位符的是数值格式，其中的字母是单位；秒的小数位（ss.0）除外。
  if (/[#?]|(?<![.0])0/u.test(tokens)) return codeDisplay(code);
  // “星期三”：写出日期比写序列号有用。
  if (/^\s*a{3,4}\s*(?:@\s*)?$/iu.test(tokens)) return DATE;
  const hasTime = /[hs]/iu.test(tokens);
  if (/[yd]/iu.test(tokens) || (/m/iu.test(tokens) && !hasTime)) return hasTime ? DATE_TIME : DATE;
  return hasTime ? TIME : null;
}

/** 按单元格样式下标（c 元素的 s 属性）排列的显示方式。 */
export async function readCellDisplays(
  zip: ZipPackage,
  part: string,
): Promise<Array<NumberDisplay | null>> {
  const custom = new Map<number, NumberDisplay | null>();
  const formats: number[] = [];
  let inCellFormats = false;
  await visitXml(zip, part, {
    open(name, attributes) {
      if (name === "numFmt") {
        custom.set(Number(attributes.numFmtId), customDisplay(attributes.formatCode ?? ""));
      } else if (name === "cellXfs") inCellFormats = true;
      else if (name === "xf" && inCellFormats) formats.push(Number(attributes.numFmtId ?? 0));
    },
    close(name) {
      if (name === "cellXfs") inCellFormats = false;
    },
  });
  return formats.map((id) => (custom.has(id) ? custom.get(id)! : builtinDisplay(id)));
}

const DAY_SECONDS = 86_400;
/** 9999-12-31 之后的数字不可能是日期。 */
const MAX_SERIAL = 2_958_466;
const pad = (value: number) => String(value).padStart(2, "0");

/** Excel 序列号换算；1900 系统把 1900-02-29 当成存在，60 以前的日期要补一天。 */
function formatSerial(serial: number, date1904: boolean, withTime: boolean): string {
  const seconds = Math.round(serial * DAY_SECONDS);
  const shifted = date1904 ? 1462 : serial < 60 ? 1 : 0;
  const time = Date.UTC(1899, 11, 30 + shifted) + seconds * 1000;
  const iso = new Date(time).toISOString();
  return withTime ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

/** 去掉 0.30000000000000004 这类二进制误差；Excel 本身只保留 15 位有效数字。 */
function plainNumber(value: number): string {
  return String(Number(value.toPrecision(15)));
}

export function formatNumericCell(
  raw: string,
  display: NumberDisplay | null | undefined,
  date1904: boolean,
): string {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value)) return raw;
  if (!display) return plainNumber(value);
  if (display.kind === "percent") return `${plainNumber(value * 100)}%`;
  if (display.kind === "code") {
    return Number.isSafeInteger(value) && value >= 0
      ? formatCode(value, display.pattern)
      : plainNumber(value);
  }
  if (value < 0 || value >= MAX_SERIAL) return plainNumber(value);
  // 不到一天的数只能是时间：内置格式 55、56 在中文版 Excel 里是“上午/下午”，在日文版里是日期。
  if (display.kind === "date" && (value === 0 || value >= 1))
    return formatSerial(value, date1904, display.withTime);
  const total = Math.round(value * DAY_SECONDS);
  const hours = Math.floor(total / 3600);
  const clock = `${pad(display.kind === "duration" ? hours : hours % 24)}:${pad(Math.floor(total / 60) % 60)}`;
  return total % 60 === 0 ? clock : `${clock}:${pad(total % 60)}`;
}
