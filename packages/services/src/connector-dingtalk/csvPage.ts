import { ConnectorError } from "@mcode/shared";

/** 在线表格用到的两种文本格式：RFC 4180 的 CSV 和 A1 写法的范围。读不懂就报错，不猜。 */

/** 列从 0 开始，行是平台上的真实行号；两端都包含。 */
export interface SheetArea {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const changed = () => new ConnectorError("platform-changed");

/** 每条记录的单元格。空文本是没有记录还是一条空记录，由调用方按行号判断。 */
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let position = 0;
  while (position <= text.length) {
    const { value, end } = readField(text, position);
    record.push(value);
    if (text[end] === ",") {
      position = end + 1;
      continue;
    }
    records.push(record);
    record = [];
    if (end >= text.length) break;
    position = text.startsWith("\r\n", end) ? end + 2 : end + 1;
  }
  return records;
}

/** end 停在分隔符、换行或文本末尾。 */
function readField(text: string, start: number): { value: string; end: number } {
  if (text[start] !== '"') {
    FIELD_END.lastIndex = start;
    const end = FIELD_END.exec(text)?.index ?? text.length;
    return { value: text.slice(start, end), end };
  }
  let value = "";
  let from = start + 1;
  for (;;) {
    const quote = text.indexOf('"', from);
    if (quote === -1) throw changed();
    value += text.slice(from, quote);
    if (text[quote + 1] !== '"') {
      const next = text[quote + 1];
      if (next !== undefined && !",\r\n".includes(next)) throw changed();
      return { value, end: quote + 1 };
    }
    value += '"';
    from = quote + 2;
  }
}

const FIELD_END = /[,\r\n]/gu;

export function columnIndex(letters: unknown): number {
  if (typeof letters !== "string" || !/^[A-Z]{1,3}$/u.test(letters)) throw changed();
  return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export function columnLetters(index: number): string {
  let letters = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  }
  return letters;
}

/** “A1:D10”“Sheet!A1:D10”或单个格子“B2”。 */
export function parseArea(value: unknown): SheetArea {
  const range = typeof value === "string" ? value.slice(value.lastIndexOf("!") + 1) : "";
  const match = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/u.exec(range);
  if (!match) throw changed();
  const [, left, top, right = left, bottom = top] = match;
  const area = {
    top: Number(top),
    bottom: Number(bottom),
    left: columnIndex(left),
    right: columnIndex(right),
  };
  if (area.top < 1 || area.bottom < area.top || area.right < area.left) throw changed();
  return area;
}

export function formatArea({ top, bottom, left, right }: SheetArea): string {
  return `${columnLetters(left)}${top}:${columnLetters(right)}${bottom}`;
}
