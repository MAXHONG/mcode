import type { EditColumnType } from "@mcode/shared";
import type { EditValue } from "#src/connectors/editingData.js";
import { fieldsOf } from "../payload.js";
import { beijingTime, invalid, isUnwritable, isWebLink, type Unwritable } from "./editValues.js";
import { isBlank, rawText, type SheetCell, type SheetInfo, type SheetRow } from "./sheetGrid.js";

/** 要写进一格的内容。column 是当时的列编号。 */
export interface CellWrite {
  column: string;
  value: unknown;
  /** 写成之后读回来应该是什么，见 SheetCell.text。 */
  written: string;
  /** 怎么比：公式不看大小写和空格，多选不看顺序。 */
  compare: "text" | "formula" | "names";
  shown: string;
  /** 要另外设的数字格式：日期存的是天数，不设就显示成一个五位数。 */
  format?: string;
  /** 原来是按文字存的“1000”，要换成数字 1000（退回时反过来）：写法一样，要看存的是不是数字才知道写没写成。 */
  numeric?: boolean;
}

/** 步骤里的一格；item 和 column 合起来对回 step.places 里的那一处。 */
export interface SentCell extends CellWrite {
  item: number;
}

const DAY_MS = 24 * 60 * 60_000;
/** 平台从 1899-12-30 数起。 */
const EPOCH_DAYS = 25_569;
const BEIJING_MS = 8 * 60 * 60_000;

/** 平台会把有的文字认成公式、数字、网址、邮箱；这几种写明是文字。 */
const MAY_CONVERT = /^[^\p{L}]|:\/\/|@|\.\p{L}/u;

function textValue(text: string): unknown {
  return MAY_CONVERT.test(text) ? { type: "text", text } : text;
}

export interface SheetValueContext {
  self: { id: string; name: string } | null;
  /** 照抄人员的那一格；那一行变了或找不到时为 null。 */
  personAt(row: string, seen: string, column: string): SheetCell | null;
}

export interface Dropdown {
  names: string[];
  multiple: boolean;
}

export function cellWrite(
  value: EditValue,
  column: string,
  now: SheetCell | undefined,
  /** 不是下拉的格子，或没有修改授权读不到时没有。 */
  dropdown: Dropdown | "unknown" | undefined,
  context: SheetValueContext,
): CellWrite | Unwritable {
  if (dropdown === "unknown" && value.kind !== "empty") return { reason: "rules-unknown" };
  const list = dropdown === "unknown" ? undefined : dropdown;
  const converted = convert(value, column, now, list, context);
  if (isUnwritable(converted)) return converted;
  const { read, write = read, compare = "text", shown, format } = converted;
  const written = rawText(read);
  const isRetyped = typeof write === "number" && now?.text === written && !isNumeric(now);
  return {
    column,
    value: write ?? "",
    written,
    compare,
    shown: shown ?? written,
    ...(format ? { format } : {}),
    ...(isRetyped ? { numeric: true } : {}),
  };
}

const isNumeric = ({ value }: SheetCell) => typeof value === "number";

/** read 是平台读出来的写法，和要写的不同时另给 write。 */
interface Converted {
  read: unknown;
  write?: unknown;
  compare?: CellWrite["compare"];
  shown?: string;
  format?: string;
}

function convert(
  value: EditValue,
  column: string,
  now: SheetCell | undefined,
  dropdown: Dropdown | undefined,
  context: SheetValueContext,
): Converted | Unwritable {
  switch (value.kind) {
    case "empty":
      return { read: null };
    case "text":
      return dropdown && value.text
        ? namesWrite([value.text], dropdown)
        : { read: value.text, write: textValue(value.text) };
    case "number":
      return dropdown ? namesWrite([String(value.value)], dropdown) : { read: value.value };
    case "flag":
      return { read: value.value };
    case "date": {
      const time = beijingTime(value.date);
      if (time === null) return invalid("date");
      const timed = value.date.includes(" ");
      return {
        read: (time + BEIJING_MS) / DAY_MS + EPOCH_DAYS,
        shown: value.date,
        ...(now && isDateCell(now) ? {} : { format: timed ? "yyyy/MM/dd HH:mm:ss" : "yyyy/MM/dd" }),
      };
    }
    case "options":
      if (dropdown) return namesWrite([...new Set(value.names)], dropdown);
      // 没有下拉的列里就是普通文字。
      return { read: value.names.join("、"), write: textValue(value.names.join("、")) };
    case "people":
      return peopleWrite(value.from, column, context);
    case "link": {
      if (!isWebLink(value.url)) return invalid("link");
      const link = { type: "url", text: value.text || value.url, link: value.url };
      return { read: link, shown: link.text };
    }
    case "formula":
      if (!value.formula.startsWith("=")) return invalid("other");
      return {
        read: value.formula,
        write: { type: "formula", text: value.formula },
        compare: "formula",
      };
  }
}

/** 下拉里没有的不能写：加选项要改整列的设置，这里不做。 */
function namesWrite(names: readonly string[], dropdown: Dropdown): Converted | Unwritable {
  if (names.length === 0) return { read: null };
  if (names.length > 1 && !dropdown.multiple) return invalid("option");
  if (names.some((name) => !dropdown.names.includes(name))) return { reason: "option-missing" };
  return {
    read: names.join(","),
    write: { type: "multipleValue", values: names },
    compare: "names",
    shown: names.join("、"),
  };
}

/** @ 人不通知对方，也不给对方开阅读权限。 */
function mention(id: string) {
  return {
    type: "mention",
    text: id,
    textType: "openId",
    notify: false,
    grantReadPermission: false,
  };
}

function peopleWrite(
  from: Extract<EditValue, { kind: "people" }>["from"],
  column: string,
  { self, personAt }: SheetValueContext,
): Converted | Unwritable {
  if (from === "me") {
    if (!self) return { reason: "person-unknown" };
    const read = { type: "mention", text: self.name, token: self.id };
    return { read, write: mention(self.id), shown: self.name };
  }
  const source = personAt(from.rowId, from.seen, column);
  const write = source ? writeBack(source) : undefined;
  if (!source?.text || write === undefined) return { reason: "person-unknown" };
  return { read: source.value, write, shown: source.shown };
}

/** 读出来的值换成能写回去的；写不回原样的为 undefined。 */
function writeBack({ value, text, formula }: SheetCell): unknown {
  if (formula) return { type: "formula", text };
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "string") return textValue(value);
  if (typeof value !== "object") return value;
  const segments = [value].flat().map(segmentBack);
  if (segments.includes(undefined)) return undefined;
  return segments.length === 1 ? segments[0] : segments;
}

/** 文字、链接和 @ 人；图片、附件和 @ 文档写不回去。 */
function segmentBack(value: unknown): unknown {
  if (typeof value === "string") return textValue(value);
  const { type = "text", text, link, token, segmentStyle } = fieldsOf(value);
  if (typeof text !== "string") return undefined;
  switch (type) {
    case "text":
      return { type, text, ...(segmentStyle ? { segmentStyle } : {}) };
    case "url":
      return { type, text, link: link ?? text };
    case "mention":
      return typeof token === "string" && token.startsWith("ou_") ? mention(token) : undefined;
    default:
      return undefined;
  }
}

/** 照原样写回这一格；写不回原样的为 null。 */
export function restoreOf(
  column: string,
  cell: SheetCell | undefined,
  dropdown: Dropdown | "unknown" | undefined,
): CellWrite | null {
  if (!cell?.text) return { column, value: "", written: "", compare: "text", shown: "" };
  const names = pickedNames(cell, dropdown);
  if (names) {
    const { text: written, shown } = cell;
    return {
      column,
      value: { type: "multipleValue", values: names },
      written,
      compare: "names",
      shown,
    };
  }
  const value = writeBack(cell);
  if (value === undefined) return null;
  const compare = cell.formula ? "formula" : "text";
  return { column, value, written: cell.text, compare, shown: cell.shown };
}

/** 下拉里同时选了几项的，平台读出来是用逗号连起来的文字；原样写回去会变成一项下拉里没有的。 */
function pickedNames({ text }: SheetCell, dropdown: Dropdown | "unknown" | undefined) {
  if (!dropdown || dropdown === "unknown" || dropdown.names.includes(text)) return null;
  const names = text.split(NAMES_GAP);
  return names.length > 1 && names.every((name) => dropdown.names.includes(name)) ? names : null;
}

const NAMES_GAP = /\s*[,，]\s*/u;

/** 重新插一行时照着原来的显示设格式；认不出来的不设，只有数字没有样子。 */
export function formatOf({ value, shown }: SheetCell): string | null {
  if (typeof value !== "number") return null;
  if (SHOWN_DATE.test(shown)) {
    if (shown.includes(":")) return "yyyy/MM/dd HH:mm:ss";
    return shown.includes("-") ? "yyyy-MM-dd" : "yyyy/MM/dd";
  }
  const [, sign = "", number = "", percent = ""] = /^([¥$]?)(-?[\d.,]+)(%?)$/u.exec(shown) ?? [];
  if (!sign && !percent && !number.includes(",")) return null;
  const decimals = number.includes(".") ? ".00" : "";
  return percent ? `0${decimals}%` : `${sign}#,##0${decimals}`;
}

/** 设好格式的数字显示出来和原来的数不一样。 */
export const isFormatted = ({ text, shown }: SheetCell) => shown !== text;

export const isMention = ({ value }: CellWrite) =>
  [value]
    .flat()
    .some(
      (part) => part !== null && fieldsOf(typeof part === "object" ? part : {}).type === "mention",
    );

/** 这一格现在是不是要写的内容。 */
export function isWritten(
  { written, compare, numeric }: CellWrite,
  now: SheetCell | undefined,
): boolean {
  if (numeric !== undefined && numeric !== (now !== undefined && isNumeric(now))) return false;
  const text = now?.text ?? "";
  switch (compare) {
    case "text":
      // 写的是以“=”开头的文字，平台却当成公式算了出来。
      return text === written && !(now?.formula && now.shown !== text);
    case "formula":
      return plainFormula(text) === plainFormula(written);
    case "names":
      return namesIn(text) === namesIn(written);
  }
}

const plainFormula = (text: string) => text.replaceAll(/\s/gu, "").toUpperCase();
const namesIn = (text: string) => JSON.stringify(text.split(NAMES_GAP).toSorted());

const SHOWN_DATE = /^\d{4}\s*(?:[-/.]|年)\s*\d{1,2}\s*(?:[-/.]|月)\s*\d{1,2}/u;

/** 存的是天数、显示成日期。 */
function isDateCell({ value, shown }: SheetCell): boolean {
  return typeof value === "number" && SHOWN_DATE.test(shown);
}

/** 这一列大多数格子是哪一种。 */
export function typeOfColumn(rows: readonly SheetRow[], index: number): EditColumnType {
  const counts = new Map<EditColumnType, number>();
  for (const row of rows) {
    const cell = row.cells[index];
    if (!cell?.text) continue;
    const type = typeOfCell(cell);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const [most] = [...counts].toSorted(([, a], [, b]) => b - a);
  return most?.[0] ?? "text";
}

function typeOfCell(cell: SheetCell): EditColumnType {
  const { value, formula, shown } = cell;
  if (isDateCell(cell)) return "date";
  if (formula) return /^[-+]?[\d.,]+%?$/u.test(shown) ? "number" : "text";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "flag";
  const types = [value].flat().map((part) => (typeof part === "object" ? part : null));
  if (types.some((part) => fieldsOf(part ?? {}).type === "mention")) return "people";
  return types.some((part) => fieldsOf(part ?? {}).type === "url") ? "link" : "text";
}

const NUMERIC = /^[-+]?[\d.,]+%?$/u;

/**
 * 合并过的格子只有左上角有内容，给人看和筛选时补到下面每一行，规则和资料库相同：合并的金额属于整组，
 * 只补首列，否则合计会翻倍。
 */
export function filledShown(info: SheetInfo, rows: readonly SheetRow[]): Map<string, string> {
  const filled = new Map<string, string>();
  const first = rows
    .filter((row) => !isBlank(row))
    .map(({ cells }) => cells.findIndex(({ text }) => text))
    .reduce((least, column) => Math.min(least, column), Infinity);
  const byRow = new Map(rows.map((row) => [row.row, row]));
  for (const { top, bottom, left } of info.merges) {
    const value = byRow.get(top + 1)?.cells[left]?.shown.trim();
    if (!value || (left !== first && NUMERIC.test(value))) continue;
    for (let row = top + 2; row <= bottom + 1; row++) filled.set(`${row}:${left}`, value);
  }
  return filled;
}
