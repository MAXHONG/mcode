import { ConnectorError } from "@mcode/shared";
import type { RemoteSheet } from "../library/remote.js";
import { cellText } from "./cellText.js";
import { isStaleCursor } from "./failures.js";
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
  for (const table of await listTables(call, baseId, options)) {
    const { records, complete } = await readRecords(call, baseId, table.id, remaining, options);
    remaining -= records.length;
    const cells = records.map((record) =>
      table.fields.map((field) => cellText(record[field.id], field.type)),
    );
    unread += table.fields.filter((_, column) => cells.some((row) => row[column]!.unread)).length;
    sheets.push({
      name: table.name,
      columns: table.fields.map((field) => field.name),
      rows: cells.map((row) => row.map(({ text }) => text)),
      truncated: !complete,
    });
  }
  return { sheets, unread };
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
