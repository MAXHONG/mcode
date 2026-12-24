import { ConnectorError } from "@mcode/shared";
import type { RemoteSheet } from "../library/remote.js";
import { type CellText, cellText, UNCHECKED } from "./cellText.js";
import { isInconclusive, isStaleCursor } from "./failures.js";
import {
  freshCursor,
  type JsonObject,
  optionalText,
  requireId,
  requireList,
  requireObject,
  requireText,
} from "./shape.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

/** 平台规定：一次最多查 10 张表的字段、100 条记录。 */
const TABLES_PER_CALL = 10;
const RECORDS_PER_CALL = 100;
/** 一份 AI 表格最多读这么多条，约 50 次请求；再多打开一次就要等太久。 */
const MAX_RECORDS = 5_000;
/** 分页期间数据一直在变时，从头读几次后放弃。 */
const MAX_READS = 4;
/** 所有者和管理员；高级权限不限制他们看哪些记录。 */
const UNLIMITED_ROLES = new Set(["5000", "4000"]);

interface Field {
  id: string;
  name: string;
  type: string;
}

interface Table {
  id: string;
  name: string;
  fields: Field[];
}

/** AI 表格的全部数据表。unread 是有内容没能读成文字的列数。 */
export async function readTables(
  call: CallTool,
  baseId: string,
  options: CallOptions,
): Promise<{ sheets: RemoteSheet[]; unread: number }> {
  const sheets: RemoteSheet[] = [];
  let unread = 0;
  let remaining = MAX_RECORDS;
  const limited = await isVisibilityLimited(call, baseId, options);
  const tables = await listTables(call, baseId, options);
  // 一张表都看不到，和一张表都没有是两回事，不能显示成空文件。
  if (limited && tables.length === 0) throw new ConnectorError("document-forbidden");
  for (const table of tables) {
    const { records, complete } = await readRecords(call, baseId, table.id, remaining, options);
    remaining -= records.length;
    const cells = records.map((record) => rowText(record, table.fields));
    unread += table.fields.filter((_, column) => cells.some((row) => row[column]!.unread)).length;
    sheets.push({
      name: table.name,
      columns: table.fields.map((field) => field.name),
      rows: cells.map((row) => row.map(({ text }) => text)),
      truncated: limited || !complete,
    });
  }
  return { sheets, unread };
}

/**
 * 开了高级权限时，平台只返回这个人能看到的表、列和记录，不说明少了什么。除了所有者和管理员，
 * 都不能当成读全了；查不到角色时同样处理，不让统计给出偏小却说“以此为准”的数字。
 */
export async function isVisibilityLimited(
  call: CallTool,
  baseId: string,
  options: CallOptions,
): Promise<boolean> {
  try {
    const { data } = await call("aitable", "query_user_roles", { baseId }, options);
    const { enabled, roles } = requireObject(data);
    if (typeof enabled !== "boolean") throw new ConnectorError("platform-changed");
    if (!enabled) return false;
    const held = Array.isArray(roles) ? roles.map(requireObject) : [];
    return !held.some(({ roleType }) => UNLIMITED_ROLES.has(String(roleType)));
  } catch (error) {
    if (!isInconclusive(error)) throw error;
    return true;
  }
}

function rowText(record: RecordCells, fields: readonly Field[]): CellText[] {
  const row = fields.map((field) => cellText(record[field.id], field.type));
  // 整行都空的是占位行，不补勾选框，否则会被算成一条记录。
  if (row.every(({ text }) => !text)) return row;
  return row.map((cell, column) =>
    fields[column]!.type === "checkbox" && !cell.text ? { ...cell, text: UNCHECKED } : cell,
  );
}

async function listTables(call: CallTool, baseId: string, options: CallOptions): Promise<Table[]> {
  const all = await getTables(call, { baseId }, options);
  const ids = all.map((table) => requireId(table, "tableId"));
  const tables: Table[] = [];
  for (let from = 0; from < ids.length; from += TABLES_PER_CALL) {
    const tableIds = ids.slice(from, from + TABLES_PER_CALL);
    const described = new Map(
      (await getTables(call, { baseId, tableIds }, options)).map((table) => [
        requireId(table, "tableId"),
        table,
      ]),
    );
    for (const id of tableIds) tables.push(readTable(id, described.get(id)));
  }
  return tables;
}

async function getTables(
  call: CallTool,
  args: JsonObject,
  options: CallOptions,
): Promise<JsonObject[]> {
  const { data } = await call("aitable", "get_tables", args, options);
  return requireList(requireObject(data), "tables").map(requireObject);
}

function readTable(id: string, source: JsonObject | undefined): Table {
  if (!source) throw new ConnectorError("platform-changed");
  const fields = requireList(source, "fields").map((value) => {
    const field = requireObject(value);
    return {
      id: requireId(field, "fieldId"),
      name: requireText(field, "fieldName"),
      type: requireText(field, "type"),
    };
  });
  return { id, name: requireText(source, "tableName"), fields };
}

type RecordCells = JsonObject;

async function readRecords(
  call: CallTool,
  baseId: string,
  tableId: string,
  limit: number,
  options: CallOptions,
): Promise<{ records: RecordCells[]; complete: boolean }> {
  for (let read = 1; ; read++) {
    try {
      return await readAllPages(call, { baseId, tableId }, limit, options);
    } catch (error) {
      if (!isStaleCursor(error) || read === MAX_READS) throw error;
    }
  }
}

/** 从第一页读到最后一页。中途数据变了就整个重来，新旧两次的结果不能拼在一起。 */
async function readAllPages(
  call: CallTool,
  table: { baseId: string; tableId: string },
  limit: number,
  options: CallOptions,
): Promise<{ records: RecordCells[]; complete: boolean }> {
  const records = new Map<string, RecordCells>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (records.size >= limit) return { records: [...records.values()], complete: false };
    const body = await call(
      "aitable",
      "query_records",
      { ...table, limit: RECORDS_PER_CALL, ...(cursor ? { cursor } : {}) },
      options,
    );
    const data = requireObject(body.data);
    for (const value of requireList(data, "records")) {
      const record = requireObject(value);
      records.set(requireId(record, "recordId"), requireObject(record.cells));
    }
    const next = optionalText(data, "nextCursor");
    cursor = next && freshCursor(next, cursors);
  } while (cursor);
  return { records: [...records.values()], complete: true };
}
