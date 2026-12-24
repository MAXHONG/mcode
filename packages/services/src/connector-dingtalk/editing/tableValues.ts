import type { EditColumnType, EditSkipReason } from "@mcode/shared";
import { z } from "zod";
import { gridRowRules } from "../../connectors/gridRows.js";
import type { EditChange, EditValue } from "../../connectors/editingData.js";
import type { OwnPerson } from "../ownIdentity.js";
import { isObject } from "../shape.js";
import type { EditScope } from "./scope.js";
import { isDate } from "./sheetText.js";
import {
  cellsOf,
  comparable,
  getRecords,
  type DataTable,
  shownOf,
  type TableField,
  type TableRecord,
} from "./tableRecords.js";

/** AI 表格的一格：要写的值换成平台的写法。 */

export const fieldWriteSchema = z.object({
  field: z.string(),
  /** 写之前列的类型变了就不能写。 */
  type: z.string(),
  value: z.unknown(),
  /** 写成之后读回来应该是什么。 */
  written: z.string(),
  shown: z.string(),
});
export type FieldWrite = z.infer<typeof fieldWriteSchema>;

export interface Refusal {
  reason: EditSkipReason;
  expects?: EditColumnType;
}

export const isRefusal = (value: FieldWrite | Refusal): value is Refusal => "reason" in value;

type NewOptions = Extract<EditChange, { action: "set-values" }>["newOptions"];

export interface ValueContext {
  fields: readonly TableField[];
  /** 照抄人员时，那几条现在的样子。 */
  sources: ReadonlyMap<string, TableRecord>;
  self: OwnPerson | null;
  newOptions: NewOptions;
}

type RowValues = Readonly<Record<string, EditValue>>;

/** 要照抄哪几条的人、要不要填本人，换算之前一次读回来。 */
export async function readValueContext(
  scope: EditScope,
  { id, fields }: DataTable,
  rows: readonly RowValues[],
  newOptions: NewOptions,
): Promise<ValueContext> {
  const from = rows.flatMap((row) =>
    Object.values(row).flatMap((value) => (value.kind === "people" ? [value.from] : [])),
  );
  const rowIds = from.flatMap((source) => (source === "me" ? [] : [source.rowId]));
  return {
    fields,
    sources: await getRecords(scope, id, rowIds),
    self: from.includes("me") ? await scope.self() : null,
    newOptions,
  };
}

const invalid = (expects: EditColumnType): Refusal => ({ reason: "invalid-value", expects });

export function fieldWrite(
  value: EditValue,
  field: TableField,
  context: ValueContext,
): FieldWrite | Refusal {
  if (!field.writable) return { reason: "read-only" };
  const converted = convert(value, field, context);
  if ("reason" in converted) return converted;
  const { write } = converted;
  return {
    field: field.id,
    type: field.type,
    value: write,
    written: comparable(write, field),
    shown: shownOf(write, field),
  };
}

function convert(
  value: EditValue,
  field: TableField,
  context: ValueContext,
): { write: unknown } | Refusal {
  const { type, column } = field;
  if (value.kind === "empty" || (value.kind === "options" && value.names.length === 0)) {
    if (type === "text") return { write: "" };
    if (type === "checkbox") return { write: false };
    // 官方只写了文字怎么清空，传 null 是保留原值。
    return { reason: "refused" };
  }
  switch (column) {
    case "text": {
      const text = plainOf(value);
      return text === null ? invalid("text") : { write: text };
    }
    case "number":
      return value.kind === "number" && isInRange(field, value.value)
        ? { write: value.value }
        : invalid("number");
    case "date":
      if (value.kind !== "date" || !isDate(value.date)) return invalid("date");
      return { write: beijingTime(value.date) };
    case "flag":
      return value.kind === "flag" ? { write: value.value } : invalid("flag");
    case "option":
    case "options":
      return value.kind === "options"
        ? optionsWrite([...new Set(value.names)], field, context.newOptions)
        : invalid(column);
    case "people":
      return value.kind === "people" ? peopleWrite(value.from, field, context) : invalid("people");
    case "link":
      if (value.kind !== "link" || !/^https?:\/\/\S+$/iu.test(value.url)) return invalid("link");
      return { write: { text: value.text || value.url, link: value.url } };
    case "other":
      return { reason: "read-only" };
  }
}

/** 文字列里填数字、日期时按原样写成文字。 */
function plainOf(value: EditValue): string | null {
  switch (value.kind) {
    case "text":
      return value.text;
    case "number":
      return String(value.value);
    case "date":
      return value.date;
    default:
      return null;
  }
}

/** 带上时区写：平台读出来的也是这个样子。 */
const beijingTime = (date: string) => `${date.slice(0, 10)}T${date.slice(11) || "00:00"}:00+08:00`;

/** 进度写 75 平台也会收下，存成 7500%；评分超出范围会被拒绝。 */
function isInRange({ type, config }: TableField, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (type !== "progress" && type !== "rating") return true;
  const { min, max, customizeRange } = config;
  if (type === "progress" && customizeRange !== true) return value >= 0 && value <= 1;
  return (
    (typeof min !== "number" || value >= min) &&
    (typeof max !== "number" || value <= max) &&
    (type === "progress" || Number.isInteger(value))
  );
}

/** 只给名字时，平台会把没有的选项悄悄加上；已有的写编号，没有的一定要用户同意过。 */
function optionsWrite(
  names: readonly string[],
  { id, column, options }: TableField,
  newOptions: NewOptions,
): { write: unknown } | Refusal {
  if (column === "option" && names.length > 1) return invalid("option");
  const chosen = names.map((name) => {
    const option = options.find((one) => one.name === name);
    if (option) return option;
    return newOptions.some((one) => one.columnId === id && one.name === name) ? name : null;
  });
  if (chosen.includes(null)) return { reason: "option-missing" };
  // 平台不收编号和名字混着写的，有新增的就都写名字。
  const write = chosen.some((option) => typeof option === "string") ? names : chosen;
  return { write: column === "option" ? write[0] : write };
}

function peopleWrite(
  from: Extract<EditValue, { kind: "people" }>["from"],
  field: TableField,
  { fields, sources, self }: ValueContext,
): { write: unknown } | Refusal {
  if (from === "me") return self ? { write: [{ ...self }] } : { reason: "person-unknown" };
  const source = sources.get(from.rowId);
  const people = source?.cells[field.id];
  const same = source && gridRowRules.sameCell(from.seen, field.id, cellsOf(fields, source));
  return people && same ? { write: people } : { reason: "person-unknown" };
}

/** 读出来和写进去是同一种写法的，可以原样写回；附件和富文本不行。 */
const SAME_SHAPE: ReadonlySet<string> = new Set([
  "text",
  "telephone",
  "email",
  "barcode",
  "idCard",
  "singleSelect",
  "multipleSelect",
  "checkbox",
  "date",
  "user",
  "url",
  "department",
  "group",
  "geolocation",
  "unidirectionalLink",
  "bidirectionalLink",
]);

/** 原来的内容写回去要写什么；写不回去的为 null。原来是空的，只有文字和勾选框能再清空。 */
export function writeBack(value: unknown, field: TableField): FieldWrite | null {
  const back = (write: unknown): FieldWrite => ({
    field: field.id,
    type: field.type,
    value: write,
    written: comparable(write, field),
    shown: shownOf(write, field),
  });
  if (value === undefined || value === null || value === "") {
    if (field.type === "checkbox") return back(false);
    return field.type === "text" ? back("") : null;
  }
  // 数字读出来是文字，写要用数字。
  if (field.column === "number") return Number.isFinite(Number(value)) ? back(Number(value)) : null;
  return SAME_SHAPE.has(field.type) ? back(value) : null;
}

/** 列还是原来的类型，选项都还在，才能写；不然平台会自己新增一个选项。 */
export function canWrite(
  fields: readonly TableField[],
  { field: id, type, value }: FieldWrite,
  newOptions: NewOptions,
): boolean {
  const field = fields.find((one) => one.id === id);
  if (field?.type !== type) return false;
  if (field.column !== "option" && field.column !== "options") return true;
  return [value]
    .flat()
    .every((option) =>
      isObject(option)
        ? field.options.some((one) => one.id === option.id && one.name === option.name)
        : field.options.some((one) => one.name === option) ||
          newOptions.some((one) => one.columnId === id && one.name === option),
    );
}
