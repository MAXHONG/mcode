import type { ParsedDocument } from "../contract.js";
import { lineAnchor } from "../anchors.js";
import { DocumentBuilder } from "../documentBuilder.js";
import { shapeTable } from "../tableShape.js";
import { cleanText } from "../textTools.js";
import { MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "../tableLimits.js";

interface CsvRecord {
  /** 起止行号，从 1 开始；单元格里有换行时跨多行。 */
  from: number;
  to: number;
  cells: string[];
}

interface CsvResult {
  records: CsvRecord[];
  /** 到文件末尾引号仍未闭合，说明引号不是用来包单元格的。 */
  unclosed: boolean;
  truncated: boolean;
}

const DELIMITERS = [",", "\t", ";", "|"];
const SAMPLE_RECORDS = 20;

interface CsvOptions {
  delimiter: string;
  quotes: boolean;
  firstLine: number;
  maxRecords: number;
}

/** RFC 4180：引号内可以有分隔符和换行，两个引号表示一个引号。text 的换行已统一为 \n。 */
function parseCsv(text: string, options: CsvOptions): CsvResult {
  const records: CsvRecord[] = [];
  let line = options.firstLine;
  let from = line;
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let filled = 0;
  const endRecord = () => {
    cells.push(cell);
    cell = "";
    if (cells.some((value) => value.trim())) {
      records.push({ from, to: line, cells });
      filled += cells.filter((value) => value.trim()).length;
    }
    cells = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else {
        cell += char;
        if (char === "\n") line += 1;
      }
    } else if (char === '"' && options.quotes && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (char === options.delimiter) {
      cells.push(cell);
      cell = "";
    } else if (char === "\n") {
      endRecord();
      line += 1;
      from = line;
      if (records.length >= options.maxRecords || filled >= MAX_TABLE_CELLS) {
        return { records, unclosed: false, truncated: text.slice(index + 1).trim() !== "" };
      }
    } else cell += char;
  }
  if (cell || cells.length > 0) endRecord();
  return { records, unclosed: quoted, truncated: false };
}

/** 取让前几行列数最一致的分隔符；都分不出两列时按逗号处理。 */
function detectDelimiter(text: string): string {
  let best = { delimiter: ",", score: 0 };
  for (const delimiter of DELIMITERS) {
    const { records } = parseCsv(text, {
      delimiter,
      quotes: true,
      firstLine: 1,
      maxRecords: SAMPLE_RECORDS,
    });
    const counts = new Map<number, number>();
    for (const { cells } of records) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
    for (const [columns, count] of counts) {
      const score = columns > 1 ? (count / records.length) * 100 + Math.min(columns, 20) : 0;
      if (score > best.score) best = { delimiter, score };
    }
  }
  return best.delimiter;
}

export function parseCsvDocument(rawText: string): ParsedDocument {
  let text = cleanText(rawText);
  let firstLine = 1;
  // Excel 用首行 sep=; 声明分隔符。
  const declared = /^sep=(.)\n/u.exec(text);
  if (declared) {
    text = text.slice(declared[0].length);
    firstLine = 2;
  }
  const options: CsvOptions = {
    delimiter: declared?.[1] ?? detectDelimiter(text),
    quotes: true,
    firstLine,
    maxRecords: MAX_TABLE_ROWS + 1,
  };
  let result = parseCsv(text, options);
  if (result.unclosed) result = parseCsv(text, { ...options, quotes: false });

  const builder = new DocumentBuilder();
  const { records } = result;
  const wide = records.some((record) => record.cells.length > MAX_TABLE_COLUMNS);
  const shape = shapeTable(records.map((record) => record.cells.slice(0, MAX_TABLE_COLUMNS)));
  const truncated = result.truncated || wide;
  const span = (first: number, last = first) => lineAnchor(records[first]!.from, records[last]!.to);
  if (shape) {
    for (const index of shape.leading) {
      const cells = records[index]!.cells.filter((cell) => cell.trim());
      builder.text(span(index), cells.join("  "));
    }
    if (shape.columns.length > 0) {
      builder.table({
        columns: shape.columns,
        rows: shape.rows.map((row) => ({
          anchor: span(row.index),
          cells: row.cells.map((cell) => cell.trim()),
        })),
        truncated,
        blockAnchor: (first, last) =>
          first < 0 ? span(shape.header) : span(shape.rows[first]!.index, shape.rows[last]!.index),
      });
    }
  }
  if (truncated) builder.warn({ code: "content-truncated", detail: String(shape?.rows.length) });
  return builder.finish("csv", null);
}
