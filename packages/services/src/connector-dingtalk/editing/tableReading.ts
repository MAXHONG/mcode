import type { EditOutline, EditPage, GridRow } from "../../connectors/editingData.js";
import { isVisibilityLimited } from "../tableReader.js";
import type { EditScope } from "./scope.js";
import {
  listTables,
  readFields,
  readRecordPage,
  toColumn,
  toGridRow,
  unreadIn,
} from "./tableRecords.js";

/** 读 AI 表格：有哪些数据表和列，再一页一页读记录。 */

export async function readTableOutline(scope: EditScope): Promise<EditOutline> {
  const grids = [];
  for (const { id, name } of await listTables(scope)) {
    const fields = await readFields(scope, id);
    // 平台不给总条数，读完才知道。
    grids.push({ id, name, columns: fields.map(toColumn), rowCount: null });
  }
  return { headings: [], grids };
}

export async function readTableRows(
  scope: EditScope,
  { gridId, cursor }: { gridId: string; cursor: string | null },
): Promise<EditPage<GridRow>> {
  const fields = await readFields(scope, gridId);
  const { records, next } = await readRecordPage(scope, gridId, cursor);
  const unread = records.reduce((sum, record) => sum + unreadIn(fields, record), 0);
  const { signal } = scope;
  // 看不到的记录平台不会说，要写明可能有，免得把数出来的当成总数。
  const limited =
    next === null &&
    (await isVisibilityLimited(scope.read, scope.nodeId, { priority: "interactive", signal }));
  return {
    items: records.map((record) => toGridRow(fields, record)),
    nextCursor: next,
    unread,
    ...(limited ? { gap: "hidden-records" as const } : {}),
  };
}
