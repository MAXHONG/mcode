import type { EditColumnType, EditSkipReason } from "@mcode/shared";
import { z } from "zod";
import type { EditValue } from "../../connectors/editingData.js";
import { isObject, type JsonObject } from "../shape.js";
import { isBlankCell, type SheetCell } from "./sheetGrid.js";
import {
  dateLike,
  dateOf,
  dateText,
  holdsValue,
  isDate,
  isNumber,
  momentOf,
  plainNumber,
  plainText,
  storedNumber,
} from "./sheetText.js";

/** 在线表格的一格：要写的值换成平台的写法，写完再看读回来的是不是它。 */

/**
 * 平台没有说会把写进去的文字存成什么：
 * - loose：数字、日期换了显示格式也算，数值本身不能差；
 * - exact：显示的一个字都不能变，编号、手机号、以“=”开头的文字；
 * - formula：不看空格和大小写。
 */
const expectedSchema = z.object({
  how: z.enum(["loose", "exact", "formula", "flag"]),
  text: z.string(),
});
type Expected = z.infer<typeof expectedSchema>;

export const cellWriteSchema = z.object({
  /** set_cell_range 里的一格。 */
  cell: z.record(z.string(), z.unknown()),
  expected: expectedSchema,
});
export type CellWrite = z.infer<typeof cellWriteSchema>;

export interface Unwritable {
  reason: EditSkipReason;
  expects?: EditColumnType;
}

export const isUnwritable = (value: CellWrite | Unwritable): value is Unwritable =>
  "reason" in value;

/** 这一格的其他情况，只有写之前才读。 */
export interface CellFacts {
  dropdown: Dropdown | null;
  checkbox: boolean;
  /** 带链接、图片等的富文本片段；普通文字为 null。 */
  segments: JsonObject[] | null;
  /** 数字、日期的显示格式；平台没有给时为 null。 */
  format: string | null;
  /** 整格的链接，和能选、能勾的设置，可以原样写回去；没有时为空。写内容时不带上，平台就保留原来的。 */
  extras: JsonObject;
}

export const PLAIN_CELL: CellFacts = {
  dropdown: null,
  checkbox: false,
  segments: null,
  format: null,
  extras: {},
};

export interface Dropdown {
  /** 平台说不清有哪些选项时为 null。 */
  names: string[] | null;
}

const invalid = (expects: EditColumnType): Unwritable => ({ reason: "invalid-value", expects });

export const EMPTY_CELL: CellWrite = {
  cell: { type: "text", text: "" },
  expected: { how: "exact", text: "" },
};

/** sample 是同一列别的格子里的日期，照着它的样子写。 */
export function cellWrite(
  value: EditValue,
  facts: CellFacts,
  sample: string | null,
): CellWrite | Unwritable {
  if (facts.checkbox) {
    if (value.kind === "empty") return checkboxWrite(false);
    return value.kind === "flag" ? checkboxWrite(value.value) : invalid("flag");
  }
  if (value.kind === "empty") return EMPTY_CELL;
  if (facts.dropdown) return optionWrite(value, facts.dropdown);
  switch (value.kind) {
    case "text":
      return textWrite(value.text);
    case "number":
      return {
        cell: textCell(plainNumber(value.value)),
        expected: loose(plainNumber(value.value)),
      };
    case "date":
      return isDate(value.date)
        ? { cell: textCell(dateLike(value.date, sample)), expected: loose(value.date) }
        : invalid("date");
    case "options":
      return textWrite(value.names.join("、"));
    case "flag":
      return { cell: textCell(value.value ? "TRUE" : "FALSE"), expected: flagOf(value.value) };
    case "formula":
      return value.formula.startsWith("=") ? formulaWrite(value.formula) : invalid("other");
    // 在线表格里认不出这两种列，不会要求这样填；填了也读不回来核对。
    case "people":
    case "link":
      return invalid("text");
  }
}

const textCell = (text: string): JsonObject => ({ type: "text", text });
const loose = (text: string): Expected => ({ how: "loose", text });
const flagOf = (checked: boolean): Expected => ({ how: "flag", text: checked ? "TRUE" : "FALSE" });

/**
 * 当成文字写才不会变样的：编号、手机号会丢掉前面的 0，太长的变成科学计数，“12E3”变成 12000，“3/4”“1-2”变成
 * 日期。
 */
const CODE = /^(?:0\d+|\d{11,}|\d+(?:\.\d+)?e[-+]?\d+|\d{1,4}[-/]\d{1,2})$/iu;

function textWrite(text: string): CellWrite {
  // 官方说明：要写字面的等号，前面加一个单引号。
  if (text.startsWith("=")) return { cell: textCell(`'${text}`), expected: { how: "exact", text } };
  if (CODE.test(text))
    return {
      cell: { ...textCell(text), cellStyles: { numberFormat: TEXT_FORMAT } },
      expected: { how: "exact", text },
    };
  return { cell: textCell(text), expected: loose(text) };
}

const TEXT_FORMAT = "@";

/** 要指定成文字才不会变样。 */
export const isCode = ({ cell }: CellWrite) =>
  isObject(cell.cellStyles) && cell.cellStyles.numberFormat === TEXT_FORMAT;

/** 带上显示格式一起写；已经指定成文字的不改。 */
export const withFormat = (write: CellWrite, format: string | null): CellWrite =>
  format === null || isCode(write)
    ? write
    : { ...write, cell: { ...write.cell, cellStyles: { numberFormat: format } } };

const formulaWrite = (formula: string): CellWrite => ({
  cell: textCell(formula),
  expected: { how: "formula", text: formula },
});

const checkboxWrite = (checked: boolean): CellWrite => ({
  cell: { dataValidation: { type: "checkbox", checked } },
  expected: flagOf(checked),
});

/** 不在下拉里的一律不写：平台可能照样收下，看起来像悄悄加了一个选项。 */
function optionWrite(value: EditValue, { names }: Dropdown): CellWrite | Unwritable {
  const wanted =
    value.kind === "options" ? value.names : value.kind === "text" ? [value.text] : null;
  // 官方没有说明多选要怎么写进一格，只写一个。
  if (wanted?.length !== 1) return invalid("option");
  const [name] = wanted;
  if (names === null) return { reason: "rules-unknown" };
  if (!names.includes(name!)) return { reason: "option-missing" };
  return { cell: textCell(name!), expected: loose(name!) };
}

/** 写回原来的内容；写不回原样的为 null。 */
export function writeBack(cell: SheetCell, facts: CellFacts): CellWrite | null {
  if (facts.checkbox) return checkboxWrite(isTicked(cell));
  if (cell.formula) return formulaWrite(cell.raw!);
  if (facts.segments) {
    if (!facts.segments.every(({ type }) => type === "text" || type === "link")) return null;
    return {
      cell: { type: "richText", texts: facts.segments },
      expected: { how: "exact", text: cell.shown },
    };
  }
  const stored = storedNumber(cell.raw);
  // 是文字，或平台没有给原值。
  if (stored === null) return textWrite(cell.raw ?? cell.shown);
  // 显示的可能四舍五入过，也可能没有显示时间，都按原值写。
  const moment = dateOf(cell.shown) && momentOf(cell);
  if (moment !== null) {
    const date = dateText(moment);
    return { cell: textCell(dateLike(date, cell.shown)), expected: loose(date) };
  }
  const number = isNumber(cell.raw!) ? cell.raw! : plainNumber(stored);
  return { cell: textCell(number), expected: loose(number) };
}

const isTicked = ({ shown }: SheetCell) => /^(?:true|是|√)$/iu.test(shown.trim());

/** 图片和附件：显示的文字里看不出来，盖掉就找不回了。 */
export function holdsFiles({ segments }: CellFacts): boolean {
  return segments?.some(({ type }) => type === "image" || type === "attachment") ?? false;
}

export function isWritten({ how, text }: Expected, cell: SheetCell): boolean {
  const { shown, raw, formula } = cell;
  if (how === "formula") return formula && plainFormula(raw!) === plainFormula(text);
  if (formula) return false;
  switch (how) {
    case "exact":
      if (!text) return isBlankCell(cell);
      // 平台可能把写在前面的单引号也显示出来。
      return plainText(shown) === plainText(text) || (text.startsWith("=") && shown === `'${text}`);
    case "flag":
      return (isTicked(cell) ? "TRUE" : "FALSE") === text;
    case "loose":
      return holdsValue(text, cell);
  }
}

const plainFormula = (text: string) => text.replaceAll(/\s/gu, "").toUpperCase();
