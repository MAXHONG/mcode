import { ConnectorError } from "@mcode/shared";
import type { EditGrid, EditPage, GridRow } from "#src/connectors/editingData.js";
import { readBitableInfo } from "../bitable.js";
import { isAllowed } from "../documentFacts.js";
import type { EditTarget } from "./operation.js";
import {
  countRecords,
  gridOf,
  readTable,
  readTables,
  rowOf,
  searchRecords,
} from "./tableRecords.js";

export async function tableGrids(target: EditTarget): Promise<EditGrid[]> {
  const { api, document, scope } = target;
  const { advanced } = await readBitableInfo(api, document, scope);
  // 开了高级权限，看不到的记录会不作声地少掉，数出来的条数不能当成全部。
  const complete =
    !advanced ||
    (await isAllowed(api, { type: "bitable", token: document }, "manage_public", scope)) === true;
  const tables = await readTables(target);
  return Promise.all(
    tables.map(async (table) =>
      gridOf(table, complete ? await countRecords(target, table.id) : null),
    ),
  );
}

/** 游标里带着总条数：翻页途中有人加了或删了记录，后面几页会串，要从头再读。 */
export async function tableRows(
  target: EditTarget,
  gridId: string,
  cursor: string | null,
): Promise<EditPage<GridRow>> {
  const [, expected, pageToken] = /^(\d+):(.+)$/u.exec(cursor ?? "") ?? [];
  if (cursor !== null && !pageToken) throw new ConnectorError("invalid-request");
  let unread = 0;
  const table = await readTable(target, gridId, () => unread++);
  const page = await searchRecords(target, gridId, { pageToken: pageToken ?? null });
  if (expected !== undefined && page.total !== Number(expected))
    throw new ConnectorError("conflict");
  const items = page.records.map((record) => rowOf(table, record));
  return { items, nextCursor: page.next === null ? null : `${page.total}:${page.next}`, unread };
}
