import { ConnectorError, type EditColumnType, type EditSpot } from "@mcode/shared";
import { gridRowRules, rowNameOf, type GridCells } from "../../connectors/gridRows.js";
import type { EditColumn, GridRow } from "../../connectors/editingData.js";
import { cellText, UNCHECKED } from "../cellText.js";
import { isStaleCursor } from "../failures.js";
import {
  isObject,
  type JsonObject,
  optionalText,
  requireId,
  requireList,
  requireObject,
  requireText,
} from "../shape.js";
import type { DingtalkTool } from "../tools.js";
import { chunk } from "./plan.js";
import type { EditScope } from "./scope.js";

/** AI 表格的列和记录：读出来，和怎么比较、怎么显示。 */

/** 平台的列类型对应到通用的哪一种，能不能填。没有列出的不认识，也不能填。 */
const COLUMN_TYPES: Readonly<Record<string, { type: EditColumnType; writable: boolean }>> = {
  text: { type: "text", writable: true },
  telephone: { type: "text", writable: true },
  email: { type: "text", writable: true },
  barcode: { type: "text", writable: true },
  // 平台说明富文本读出来会丢掉颜色和 @ 的人，改了就退不回原样。
  richText: { type: "text", writable: false },
  number: { type: "number", writable: true },
  currency: { type: "number", writable: true },
  progress: { type: "number", writable: true },
  rating: { type: "number", writable: true },
  date: { type: "date", writable: true },
  checkbox: { type: "flag", writable: true },
  singleSelect: { type: "option", writable: true },
  multipleSelect: { type: "options", writable: true },
  user: { type: "people", writable: true },
  url: { type: "link", writable: true },
  creator: { type: "people", writable: false },
  lastModifier: { type: "people", writable: false },
  createdTime: { type: "date", writable: false },
  lastModifiedTime: { type: "date", writable: false },
};
const UNKNOWN = { type: "other", writable: false } as const;

const NUMBERS: ReadonlySet<string> = new Set(["number", "currency", "progress", "rating"]);
const SELECTS: ReadonlySet<string> = new Set(["singleSelect", "multipleSelect"]);
/** 平台自己算出来的列，没有人动也会变，不能拿来判断有没有被改过。 */
const DERIVED: ReadonlySet<string> = new Set([
  "formula",
  "creator",
  "lastModifier",
  "createdTime",
  "lastModifiedTime",
]);

export interface TableField {
  id: string;
  name: string;
  /** 平台的类型名。 */
  type: string;
  column: EditColumnType;
  writable: boolean;
  /** 公式、AI 生成的内容等，自己会变。 */
  derived: boolean;
  /** 单选、多选的选项。 */
  options: ReadonlyArray<{ id: string; name: string }>;
  config: JsonObject;
}

export interface DataTable {
  id: string;
  name: string;
  fields: TableField[];
}

export interface TableRecord {
  id: string;
  /** 键是列的编号；没有内容的不在里面。 */
  cells: JsonObject;
}

export async function tableData(
  scope: EditScope,
  tool: DingtalkTool<"aitable">,
  args: JsonObject,
): Promise<JsonObject> {
  const { data } = await scope.read("aitable", tool, { baseId: scope.nodeId, ...args });
  return requireObject(data);
}

export async function listTables(scope: EditScope): Promise<Array<{ id: string; name: string }>> {
  const data = await tableData(scope, "get_tables", {});
  return requireList(data, "tables").map((value) => {
    const table = requireObject(value);
    return { id: requireId(table, "tableId"), name: requireText(table, "tableName") };
  });
}

export async function readDataTable(scope: EditScope, id: string): Promise<DataTable> {
  const found = (await listTables(scope)).find((table) => table.id === id);
  if (!found) throw new ConnectorError("not-found");
  return { ...found, fields: await readFields(scope, id) };
}

export async function readFields(scope: EditScope, tableId: string): Promise<TableField[]> {
  const data = await tableData(scope, "get_fields", { tableId });
  return requireList(data, "fields").map((value) => {
    const field = requireObject(value);
    const type = requireText(field, "type");
    const { type: column, writable } = Object.hasOwn(COLUMN_TYPES, type)
      ? COLUMN_TYPES[type]!
      : UNKNOWN;
    // AI 列的内容由平台生成，和公式一样不能填，也随时会变。
    const isGenerated = isObject(field.aiConfig);
    const config = isObject(field.config) ? field.config : {};
    return {
      id: requireId(field, "fieldId"),
      name: requireText(field, "fieldName"),
      type,
      column,
      writable: writable && !isGenerated,
      derived: isGenerated || DERIVED.has(type),
      options: SELECTS.has(type) ? readOptions(config) : [],
      config,
    };
  });
}

function readOptions(config: JsonObject): TableField["options"] {
  return requireList({ list: config.options ?? [] }, "list").map((value) => {
    const option = requireObject(value);
    return { id: requireId(option, "id"), name: requireText(option, "name") };
  });
}

/** 平台规定一次最多 100 条。 */
export const RECORDS_PER_CALL = 100;

export async function readRecordPage(
  scope: EditScope,
  tableId: string,
  cursor: string | null,
): Promise<{ records: TableRecord[]; next: string | null }> {
  try {
    const data = await tableData(scope, "query_records", {
      tableId,
      limit: RECORDS_PER_CALL,
      ...(cursor === null ? {} : { cursor }),
    });
    const next = optionalText(data, "nextCursor");
    // 给了同一个游标，再读下去永远没有完。
    if (next !== null && next === cursor) throw new ConnectorError("platform-changed");
    return { records: readRecords(data), next };
  } catch (error) {
    // 翻页途中数据变了，已经读到的都不能用了。
    throw isStaleCursor(error) ? new ConnectorError("conflict") : error;
  }
}

/** 按编号读；不在了的没有。 */
export async function getRecords(
  scope: EditScope,
  tableId: string,
  ids: readonly string[],
): Promise<Map<string, TableRecord>> {
  const found = new Map<string, TableRecord>();
  for (const recordIds of chunk([...new Set(ids)], RECORDS_PER_CALL)) {
    const data = await tableData(scope, "query_records", { tableId, recordIds });
    for (const record of readRecords(data)) found.set(record.id, record);
  }
  return found;
}

function readRecords(data: JsonObject): TableRecord[] {
  return requireList(data, "records").map((value) => {
    const record = requireObject(value);
    return { id: requireId(record, "recordId"), cells: requireObject(record.cells) };
  });
}

/** 用来比较的写法：人按编号，日期按时刻，数字不看末尾的 0。没有勾选和点掉的一样。 */
export function comparable(value: unknown, { type }: Pick<TableField, "type">): string {
  if (value === null || value === undefined || value === "") return "";
  if (NUMBERS.has(type)) return Number.isFinite(Number(value)) ? String(Number(value)) : "?";
  switch (type) {
    case "date": {
      const time = typeof value === "number" ? value : Date.parse(String(value));
      return Number.isNaN(time) ? String(value) : String(time);
    }
    case "checkbox":
      return value === true ? "true" : "";
    case "user":
      return joined([value].flat().map(personKey));
    case "singleSelect":
    case "multipleSelect":
      return joined([value].flat().map((option) => (isObject(option) ? option.name : option)));
    case "url": {
      const { text, link } = isObject(value) ? value : { text: value, link: value };
      return joined([text ?? link, link], false);
    }
    case "attachment":
      // 网址带着会过期的签名，每次都不同。
      return joined(
        [value].flat().map((file) => {
          const { resourceId, filename, size } = isObject(file) ? file : {};
          return resourceId ?? `${String(filename)} ${String(size)}`;
        }),
        false,
      );
    default:
      return typeof value === "string" ? value : JSON.stringify(value);
  }
}

/** 没有给出内部编号的才看另一种。 */
function personKey(person: unknown): unknown {
  const { userId, userRef } = isObject(person) ? person : {};
  return userId ?? userRef;
}

function joined(parts: readonly unknown[], isSet = true): string {
  const texts = parts.map(String);
  if (texts.length === 0) return "";
  return JSON.stringify(isSet ? texts.toSorted() : texts);
}

/** 列的显示格式规定的小数位数；百分数按小数算。 */
const DIGITS: Readonly<Record<string, number>> = {
  INT: 0,
  FLOAT_1: 1,
  FLOAT_2: 2,
  FLOAT_3: 3,
  FLOAT_4: 4,
  THOUSAND: 0,
  THOUSAND_FLOAT: 2,
  PERCENT: 2,
  PERCENT_FLOAT: 4,
};

/** 平台可能按这一列规定的小数位数四舍五入。只用在刚写完核对时：之后有人改的数可能也差这么一点。 */
export function isRounded({ type, config }: TableField, wanted: string, value: unknown): boolean {
  const digits = DIGITS[String(config.formatter)];
  if (!NUMBERS.has(type) || digits === undefined || !wanted || value === undefined) return false;
  const now = Number(value);
  const isCut = Math.abs(now - Number(now.toFixed(digits))) < 1e-12;
  return isCut && Math.abs(Number(wanted) - now) <= 0.5 * 10 ** -digits + 1e-12;
}

export function cellsOf(fields: readonly TableField[], { cells }: TableRecord): GridCells {
  return Object.fromEntries(
    fields
      .filter(({ derived }) => !derived)
      .map((field) => [field.id, { text: comparable(cells[field.id], field) }]),
  );
}

export const markOf = (fields: readonly TableField[], record: TableRecord): string =>
  gridRowRules.mark(cellsOf(fields, record));

/** 平台不返回没有勾选的格子，在有内容的记录里它就是“否”。 */
export function shownOf(value: unknown, { type }: Pick<TableField, "type">): string {
  const { text } = cellText(value, type);
  return !text && type === "checkbox" ? UNCHECKED : text;
}

/** 给人看的行名：第一列就是平台当作标题的那一列。 */
const nameOf = (fields: readonly TableField[], { cells }: TableRecord): string =>
  rowNameOf(fields.map(({ id, type }) => cellText(cells[id], type).text));

/** 给人看的一整条。 */
export const summaryOf = (fields: readonly TableField[], { cells }: TableRecord): string =>
  fields.flatMap(({ id, type }) => cellText(cells[id], type).text || []).join(" | ");

export function toGridRow(fields: readonly TableField[], record: TableRecord): GridRow {
  const isBlank = summaryOf(fields, record) === "";
  return {
    rowId: record.id,
    row: null,
    name: nameOf(fields, record),
    cells: Object.fromEntries(
      fields.map((field) => {
        const value = record.cells[field.id];
        const shown = isBlank ? "" : shownOf(value, field);
        return [field.id, { shown, ...(field.type === "formula" ? { formula: true } : {}) }];
      }),
    ),
    mark: markOf(fields, record),
  };
}

/** 有内容没能换成文字的格子有几处。 */
export const unreadIn = (fields: readonly TableField[], { cells }: TableRecord): number =>
  fields.filter(({ id, type }) => cellText(cells[id], type).unread).length;

export function toColumn({ id, name, column, writable, options }: TableField): EditColumn {
  return {
    id,
    name,
    type: column,
    writable,
    ...(options.length > 0 ? { options: options.map((option) => option.name) } : {}),
  };
}

export function recordSpot(
  { name: grid, fields }: DataTable,
  record: TableRecord | undefined,
): EditSpot & { kind: "row" } {
  return { kind: "row", grid, row: null, name: record ? nameOf(fields, record) : "" };
}

export function fieldSpot(
  table: DataTable,
  record: TableRecord | undefined,
  field: TableField | undefined,
): EditSpot {
  return { ...recordSpot(table, record), kind: "cell", column: field?.name ?? null };
}
