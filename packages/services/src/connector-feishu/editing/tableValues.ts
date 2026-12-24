import type { EditValue } from "#src/connectors/editingData.js";
import { fieldsOf, listOf, optionalText, textOf } from "../payload.js";
import { beijingTime, invalid, isUnwritable, isWebLink, type Unwritable } from "./editValues.js";
import type { EditTarget } from "./operation.js";
import {
  comparable,
  shown,
  valueIn,
  type DataTable,
  type TableColumn,
  type TableRecord,
} from "./tableRecords.js";
import { gridRowRules } from "#src/connectors/gridRows.js";

/** 要写进一格的内容：交给平台的写法、写成之后读回来应该是什么、给人看的样子。 */
export interface CellWrite {
  column: string;
  /** 平台的列类型编号；写之前变了就不能写。 */
  type: number;
  value: unknown;
  written: string;
  shown: string;
}

export interface ValueContext {
  table: DataTable;
  /** 照抄人员时，那几行现在的样子。 */
  records: ReadonlyMap<string, TableRecord>;
  self: { id: string; name: string } | null;
  newOptions: ReadonlyArray<{ columnId: string; name: string }>;
}

const PHONE = /^\+?\d{1,64}$/u;

export function cellWrite(
  value: EditValue,
  column: TableColumn,
  context: ValueContext,
): CellWrite | Unwritable {
  if (!column.writable) return { reason: "read-only" };
  const converted = convert(value, column, context);
  if (isUnwritable(converted)) return converted;
  const { read, write = read } = converted;
  const { cells } = context.table;
  return {
    column: column.id,
    type: column.field.type,
    value: write,
    written: comparable(read, column, cells),
    shown: shown(read, column, cells),
  };
}

/** read 是平台读出来的写法，和要写的不同时另给 write。 */
interface Converted {
  read: unknown;
  write?: unknown;
}

function convert(
  value: EditValue,
  column: TableColumn,
  context: ValueContext,
): Converted | Unwritable {
  if (value.kind === "empty") return column.type === "flag" ? { read: false } : { read: null };
  switch (column.type) {
    case "text": {
      const text = plainOf(value);
      if (text === null) return invalid("text");
      if (column.field.type !== PHONE_COLUMN) return { read: text || null };
      const digits = text.replaceAll(/[\s-]/gu, "");
      return PHONE.test(digits) ? { read: digits } : invalid("text");
    }
    case "number":
      return value.kind === "number" ? { read: value.value } : invalid("number");
    case "date": {
      const time = value.kind === "date" ? beijingTime(value.date) : null;
      return time === null ? invalid("date") : { read: time };
    }
    case "flag":
      return value.kind === "flag" ? { read: value.value } : invalid("flag");
    case "option":
    case "options": {
      if (value.kind !== "options") return invalid(column.type);
      const names = [...new Set(value.names)];
      if (names.length === 0) return { read: null };
      if (column.type === "option" && names.length > 1) return invalid("option");
      const allowed = optionsFor(column, context.newOptions);
      if (names.some((name) => !allowed.has(name))) return { reason: "option-missing" };
      return { read: column.type === "option" ? names[0] : names };
    }
    case "people":
      return value.kind === "people" ? peopleFor(value.from, column, context) : invalid("people");
    case "link":
      if (value.kind !== "link" || !isWebLink(value.url)) return invalid("link");
      return { read: { text: value.text || value.url, link: value.url } };
    case "other":
      return { reason: "read-only" };
  }
}

const PHONE_COLUMN = 13;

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

export function optionsFor(
  { id, options = [] }: TableColumn,
  added: ValueContext["newOptions"],
): ReadonlySet<string> {
  const approved = added.filter(({ columnId }) => columnId === id).map(({ name }) => name);
  return new Set([...options, ...approved]);
}

function peopleFor(
  from: Extract<EditValue, { kind: "people" }>["from"],
  column: TableColumn,
  { table, records, self }: ValueContext,
): Converted | Unwritable {
  if (from === "me") {
    if (self === null) return { reason: "person-unknown" };
    return { read: [self], write: [{ id: self.id }] };
  }
  const source = records.get(from.rowId);
  const people = source ? valueIn(source, column) : null;
  const same = source && gridRowRules.sameCell(from.seen, column.id, cellIn(table, source, column));
  if (!people || !same) return { reason: "person-unknown" };
  return { read: people, write: writeBack(people, column) };
}

const cellIn = (table: DataTable, record: TableRecord, column: TableColumn) => ({
  [column.id]: { text: comparable(valueIn(record, column), column, table.cells) },
});

type RowValues = Readonly<Record<string, EditValue>>;

/** 要照抄哪几行的人，要不要填本人：换算之前先一次读回来。 */
export async function readPeople(
  { people, scope }: EditTarget,
  rows: readonly RowValues[],
): Promise<{ sources: string[]; self: ValueContext["self"] }> {
  const from = rows.flatMap((row) =>
    Object.values(row).flatMap((value) => (value.kind === "people" ? [value.from] : [])),
  );
  const sources = from.flatMap((source) => (source === "me" ? [] : [source.rowId]));
  if (!from.includes("me")) return { sources, self: null };
  const id = await people.self(scope);
  return { sources, self: { id, name: people.nameOf(id) ?? "" } };
}

/** 读出来的值换成能写回去的；写不回原样的为 undefined。 */
export function writeBack(value: unknown, { field }: TableColumn): unknown {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case 1: {
      if (typeof value === "string") return value;
      const segments = listOf(value).map(fieldsOf);
      // @ 过人、文档的文字写回去只剩名字。
      if (segments.some(({ type }) => type === "mention")) return undefined;
      return segments.map(({ text }) => String(text)).join("");
    }
    case 2:
    case 3:
    case 5:
    case 7:
    case 13:
      return value;
    case 4:
      return listOf(value).flat();
    case 11:
      return [value].flat(2).map((person) => ({ id: textOf(fieldsOf(person).id) }));
    case 15: {
      const { text, link } = fieldsOf(value);
      return { text: optionalText(text) ?? textOf(link), link: textOf(link) };
    }
    case 18:
    case 21:
      return listOf(fieldsOf(value).link_record_ids ?? []);
    default:
      return undefined;
  }
}
