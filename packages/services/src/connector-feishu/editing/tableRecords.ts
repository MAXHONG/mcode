import { ConnectorError, type EditColumnType, type EditSpot } from "@mcode/shared";
import type { EditColumn, EditGrid, GridRow } from "#src/connectors/editingData.js";
import { gridRowRules, rowNameOf, type GridCells } from "#src/connectors/gridRows.js";
import { readBitableInfo } from "../bitable.js";
import {
  bitableCell,
  CHECKBOX,
  readField,
  type BitableField,
  type CellContext,
} from "../bitableCells.js";
import { labelsOf } from "../labels.js";
import {
  allPages,
  countOf,
  eachPage,
  fieldsOf,
  listOf,
  optionalText,
  pageOf,
  textOf,
  type Fields,
} from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { chunks, type EditTarget } from "./operation.js";

/** 飞书多维表格的列类型编号，和怎么对应到通用的类型。没有列出的不认识，也不能填。 */
const COLUMN_TYPES: ReadonlyMap<number, { type: EditColumnType; writable: boolean }> = new Map([
  [1, { type: "text", writable: true }],
  [2, { type: "number", writable: true }],
  [3, { type: "option", writable: true }],
  [4, { type: "options", writable: true }],
  [5, { type: "date", writable: true }],
  [CHECKBOX, { type: "flag", writable: true }],
  [11, { type: "people", writable: true }],
  // 电话号码。
  [13, { type: "text", writable: true }],
  [15, { type: "link", writable: true }],
  // 创建和修改的时间、人，自动编号。
  [1001, { type: "date", writable: false }],
  [1002, { type: "date", writable: false }],
  [1003, { type: "people", writable: false }],
  [1004, { type: "people", writable: false }],
  [1005, { type: "text", writable: false }],
]);

/** 平台自己算出来的列，没有人动也会变，不能拿来判断有没有被改过。 */
const DERIVED: ReadonlySet<number> = new Set([19, 20, 1001, 1002, 1003, 1004, 1005]);

export interface TableColumn extends EditColumn {
  field: BitableField;
}

export interface DataTable {
  id: string;
  name: string;
  columns: TableColumn[];
  cells: CellContext;
}

export interface TableRecord {
  id: string;
  /** 键是列名，平台原来的值；没有内容的可能不在里面。 */
  values: Fields;
  /** 谁建的、最近谁改的；没有要这些信息时为 null。 */
  createdBy: string | null;
  createdAt: number | null;
  modifiedBy: string | null;
}

const basePath = ({ document }: EditTarget) => `/bitable/v1/apps/${document}`;
const tablePath = (target: EditTarget, table: string) =>
  `${basePath(target)}/tables/${tokenOf(table)}`;

/** 每张数据表的列；only 给出时只要其中一张。onUnread 每遇到一处读不出文字的内容调用一次。 */
export async function readTables(
  target: EditTarget,
  only?: string,
  onUnread: () => void = () => undefined,
): Promise<DataTable[]> {
  const { api, document, scope } = target;
  const { timeZone } = await readBitableInfo(api, document, scope);
  const { brand } = await api.account(scope);
  const cells: CellContext = {
    labels: labelsOf(brand),
    timeZone: timeZone ?? undefined,
    onUnread,
  };
  const tables = await allPages(async (pageToken) => {
    const query = { page_size: 100, page_token: pageToken };
    const path = `${basePath(target)}/tables`;
    return pageOf(await api.data({ route: "bitable-tables", path, query }, scope), "items");
  });
  const result: DataTable[] = [];
  for (const item of tables) {
    const table = fieldsOf(item);
    const id = tokenOf(table.table_id);
    if (only !== undefined && id !== only) continue;
    const columns = await readColumns(target, id);
    result.push({ id, name: textOf(table.name), columns, cells });
  }
  return result;
}

export async function readTable(
  target: EditTarget,
  id: string,
  onUnread?: () => void,
): Promise<DataTable> {
  const [table] = await readTables(target, id, onUnread);
  if (!table) throw new ConnectorError("not-found");
  return table;
}

async function readColumns(target: EditTarget, table: string): Promise<TableColumn[]> {
  const { api, scope } = target;
  const fields = await allPages(async (pageToken) => {
    const query = { page_size: 100, page_token: pageToken };
    const path = `${tablePath(target, table)}/fields`;
    return pageOf(await api.data({ route: "bitable-fields", path, query }, scope), "items");
  });
  return fields.map((item) => {
    const field = readField(item);
    const { field_id: id, property } = fieldsOf(item);
    const { type, writable } = COLUMN_TYPES.get(field.type) ?? { type: "other", writable: false };
    const options =
      type === "option" || type === "options"
        ? listOf(fieldsOf(property ?? {}).options ?? []).map((option) =>
            textOf(fieldsOf(option).name),
          )
        : null;
    return {
      id: tokenOf(id),
      name: field.name,
      type,
      writable,
      ...(options ? { options } : {}),
      field,
    };
  });
}

/** 一共几条；看不到的记录不算在里面。 */
export async function countRecords(target: EditTarget, table: string): Promise<number> {
  return (await searchRecords(target, table, { pageSize: 1, pageToken: null })).total;
}

export async function searchRecords(
  target: EditTarget,
  table: string,
  { pageSize = 500, pageToken }: { pageSize?: number; pageToken: string | null },
): Promise<{ records: TableRecord[]; total: number; next: string | null }> {
  const data = await target.api.data(
    {
      route: "bitable-records",
      method: "POST",
      path: `${tablePath(target, table)}/records/search`,
      query: { page_size: pageSize, page_token: pageToken, user_id_type: "open_id" },
      body: { automatic_fields: true },
    },
    target.scope,
  );
  const { items, next } = pageOf(data, "items");
  return { records: items.map(readRecord), total: countOf(data.total), next };
}

export async function* allRecords(
  target: EditTarget,
  table: string,
): AsyncGenerator<TableRecord, void, undefined> {
  const pages = eachPage(async (pageToken) => {
    const { records, next } = await searchRecords(target, table, { pageToken });
    return { items: records, next };
  });
  for await (const items of pages) yield* items as TableRecord[];
}

/** 平台一次最多查 100 条；不在了的没有。 */
export async function getRecords(
  target: EditTarget,
  table: string,
  ids: readonly string[],
  withPeople = false,
): Promise<Map<string, TableRecord>> {
  const found = new Map<string, TableRecord>();
  for (const part of chunks([...new Set(ids)], 100)) {
    const { records } = await target.api.data(
      {
        route: "bitable-record-get",
        method: "POST",
        path: `${tablePath(target, table)}/records/batch_get`,
        body: { record_ids: part, user_id_type: "open_id", automatic_fields: withPeople },
      },
      target.scope,
    );
    for (const record of listOf(records ?? []).map(readRecord)) found.set(record.id, record);
  }
  return found;
}

function readRecord(value: unknown): TableRecord {
  const { record_id: id, fields, created_time: at, ...people } = fieldsOf(value);
  const { created_by: creator, last_modified_by: editor } = people;
  return {
    id: tokenOf(id),
    values: fieldsOf(fields ?? {}),
    createdBy: creator === undefined ? null : optionalText(fieldsOf(creator).id),
    createdAt: at === undefined ? null : countOf(at),
    modifiedBy: editor === undefined ? null : optionalText(fieldsOf(editor).id),
  };
}

export function valueIn({ values }: TableRecord, { name }: TableColumn): unknown {
  return Object.hasOwn(values, name) ? values[name] : null;
}

/**
 * 用来比较的写法：人、附件、关联按编号，日期、数字按原值，同名的人和四舍五入后一样的数字才分得开。
 * 没有点过的勾选框和点掉的一样。
 */
export function comparable(value: unknown, column: TableColumn, cells: CellContext): string {
  if (value === null || value === undefined || value === "") return "";
  const ids = (key: string) => [value].flat(2).map((item) => String(fieldsOf(item)[key]));
  switch (column.field.type) {
    case 2:
    case 5:
      return String(value);
    case CHECKBOX:
      return value === true ? "true" : "";
    case 11:
    case 23:
      return ids("id").sort().join(" ");
    case 15: {
      const { text, link } = fieldsOf(value);
      return [text ?? link, link].map(String).join(" ");
    }
    case 17:
      return ids("file_token").join(" ");
    case 18:
    case 21:
      return listOf(fieldsOf(value).link_record_ids ?? []).join(" ");
    default:
      return bitableCell(value, column.field, { ...cells, onUnread: () => undefined });
  }
}

export function cellsOf(table: DataTable, record: TableRecord): GridCells {
  return Object.fromEntries(
    table.columns
      .filter(({ field }) => !DERIVED.has(field.type))
      .map((column) => [
        column.id,
        { text: comparable(valueIn(record, column), column, table.cells) },
      ]),
  );
}

export function markOf(table: DataTable, record: TableRecord): string {
  return gridRowRules.mark(cellsOf(table, record));
}

/** 只看写的那几格。 */
export function markOnly(
  table: DataTable,
  record: TableRecord,
  cells: ReadonlyArray<{ column: string }>,
): string {
  const now = cellsOf(table, record);
  return gridRowRules.mark(
    Object.fromEntries(cells.map(({ column }) => [column, now[column] ?? { text: "" }])),
  );
}

export function shownIn(table: DataTable, record: TableRecord, column: TableColumn): string {
  return shown(valueIn(record, column), column, table.cells);
}

/** 平台不返回没有点过的勾选框；在有内容的记录里它就是“否”。 */
export function shown(value: unknown, column: TableColumn, cells: CellContext): string {
  const text = bitableCell(value, column.field, cells);
  return text === "" && column.field.type === CHECKBOX ? cells.labels.no : text;
}

export function gridOf({ id, name, columns }: DataTable, rowCount: number | null): EditGrid {
  return { id, name, rowCount, columns: columns.map(({ field: _, ...column }) => column) };
}

export function rowOf(table: DataTable, record: TableRecord): GridRow {
  return {
    rowId: record.id,
    row: null,
    name: nameOf(table, record),
    cells: Object.fromEntries(
      table.columns.map((column) => [
        column.id,
        {
          shown: shownIn(table, record, column),
          ...(column.field.type === FORMULA ? { formula: true as const } : {}),
        },
      ]),
    ),
    mark: markOf(table, record),
  };
}

const FORMULA = 20;

/** 给人看是哪一条。 */
function nameOf(table: DataTable, record: TableRecord): string {
  const quiet = { ...table.cells, onUnread: () => undefined };
  return rowNameOf(
    table.columns.map((column) => bitableCell(valueIn(record, column), column.field, quiet)),
  );
}

export function rowSpot(table: DataTable, record: TableRecord | undefined): EditSpot {
  const name = record ? nameOf(table, record) : "";
  return { kind: "row", grid: table.name, row: null, name };
}

export function cellSpot(
  table: DataTable,
  record: TableRecord | undefined,
  column: string | null,
): EditSpot {
  const name = record ? nameOf(table, record) : "";
  return { kind: "cell", grid: table.name, row: null, name, column };
}

/** 整条写成一行字。 */
export function summary(table: DataTable, record: TableRecord): string {
  const quiet = { ...table.cells, onUnread: () => undefined };
  return table.columns
    .map((column) => bitableCell(valueIn(record, column), column.field, quiet))
    .filter(Boolean)
    .join(" | ");
}
