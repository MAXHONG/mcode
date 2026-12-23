import { visitXml } from "./xml.js";
import type { ZipPackage } from "./zipPackage.js";

/** 数字单元格的显示方式；其余格式按原数字输出。 */
export interface NumberDisplay {
  kind: "date" | "time" | "duration" | "percent";
  /** date 是否同时带时间。 */
  withTime: boolean;
}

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

/** 判断自定义格式：先去掉引号内文字、转义字符和 [$-804] 这类区域标记，只看第一节。 */
export function customDisplay(code: string): NumberDisplay | null {
  const [section = ""] = code.replace(/"[^"]*"|\\.|_.|\*./gu, "").split(";");
  if (/\[(?:h+|m+|s+)\]/iu.test(section)) return DURATION;
  const tokens = section.replace(/\[[^\]]*\]|AM\/PM|A\/P|上午\/下午|General/giu, "");
  if (tokens.includes("%")) return PERCENT;
  // 有数字占位符的是数值格式，其中的字母是单位；秒的小数位（ss.0）除外。
  if (/[#?]|(?<![.0])0/u.test(tokens)) return null;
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
  if (value < 0 || value >= MAX_SERIAL) return plainNumber(value);
  if (display.kind === "date") return formatSerial(value, date1904, display.withTime);
  const total = Math.round(value * DAY_SECONDS);
  const hours = Math.floor(total / 3600);
  const clock = `${pad(display.kind === "duration" ? hours : hours % 24)}:${pad(Math.floor(total / 60) % 60)}`;
  return total % 60 === 0 ? clock : `${clock}:${pad(total % 60)}`;
}
