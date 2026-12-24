import { ConnectorError } from "@mcode/shared";
import { type JsonObject, requireList, requireText } from "./shape.js";

/** 在线表格用到的两种文本格式：RFC 4180 的 CSV 和 A1 写法的范围。读不懂就报错，不猜。 */

/** 列从 0 开始，行是平台上的真实行号；两端都包含。 */
export interface SheetArea {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const changed = () => new ConnectorError("platform-changed");

/** get_range_as_csv 的一页：行号递增，每一行都换算到从 A 列开始。top 是要求从哪一行读起。 */
export function readCsvPage(
  page: JsonObject,
  top: number,
): Array<{ number: number; cells: string[] }> {
  const text = requireText(page, "csv");
  const numbers = requireList(page, "rowIndices");
  const columns = requireList(page, "colIndices").map(columnIndex);
  const records = numbers.length === 0 && text === "" ? [] : parseCsv(text);
  // 结尾多一个换行时会多出一条空记录。
  if (records.length === numbers.length + 1 && isBlank(records.at(-1)!)) records.pop();
  if (records.length !== numbers.length) throw changed();
  let previous = top - 1;
  return records.map((record, index) => {
    const number = numbers[index];
    if (typeof number !== "number" || !Number.isInteger(number) || number <= previous)
      throw changed();
    previous = number;
    return { number, cells: placeCells(record, columns) };
  });
}

function placeCells(record: readonly string[], columns: readonly number[]): string[] {
  if (record.length !== columns.length && !isBlank(record)) throw changed();
  const row: string[] = [];
  for (const [index, column] of columns.entries()) row[column] = record[index] ?? "";
  return Array.from(row, (cell) => cell ?? "");
}

const isBlank = (record: readonly string[]) => record.length === 1 && record[0] === "";

/** 每条记录的单元格。空文本是没有记录还是一条空记录，由调用方按行号判断。 */
function parseCsv(text: string): string[][] {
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
