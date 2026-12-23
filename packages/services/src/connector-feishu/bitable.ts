import type { RemoteSheet } from "#src/library/remote.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import {
  bitableCell,
  CHECKBOX,
  readField,
  type BitableField,
  type CellContext,
} from "./bitableCells.js";
import { isAllowed } from "./documentFacts.js";
import { labelsOf } from "./labels.js";
import {
  allPages,
  countOf,
  eachPage,
  fieldsOf,
  flagOf,
  optionalText,
  pageOf,
  textOf,
} from "./payload.js";
import { tokenOf } from "./remoteIds.js";
import { CellBudget, MAX_ROWS, type TableContent } from "./tableContent.js";

export interface BitableInfo {
  app: string;
  timeZone: string | null;
  /** 开了高级权限：看不到的记录会不作声地少掉，复制和导出也只开放给管理者。 */
  advanced: boolean;
}

export async function readBitableInfo(
  api: FeishuApi,
  app: string,
  scope: CallScope,
): Promise<BitableInfo> {
  const request = { route: "bitable-app", path: `/bitable/v1/apps/${app}` } as const;
  const info = fieldsOf((await api.data(request, scope)).app);
  return { app, timeZone: optionalText(info.time_zone), advanced: flagOf(info.is_advanced) };
}

/** 每张数据表一张；only 给出时只读其中一张（嵌在文档里的）。 */
export async function readBitable(
  api: FeishuApi,
  { app, timeZone, advanced }: BitableInfo,
  scope: CallScope,
  only?: string,
): Promise<TableContent> {
  const base = `/bitable/v1/apps/${app}`;
  const { brand } = await api.account(scope);
  let unread = 0;
  const cells: CellContext = {
    labels: labelsOf(brand),
    timeZone: timeZone ?? undefined,
    onUnread: () => unread++,
  };
  // 只有能管理整个表格的人才确定读全了。
  const partial =
    advanced &&
    (await isAllowed(api, { type: "bitable", token: app }, "manage_public", scope)) !== true;

  const tables = await allPages(async (pageToken) => {
    const query = { page_size: 100, page_token: pageToken };
    const request = { route: "bitable-tables", path: `${base}/tables`, query } as const;
    return pageOf(await api.data(request, scope), "items");
  });
  const budget = new CellBudget();
  const sheets: RemoteSheet[] = [];
  for (const item of tables) {
    const table = fieldsOf(item);
    const id = tokenOf(table.table_id);
    if (only !== undefined && id !== only) continue;
    const sheet = await readTable(api, `${base}/tables/${id}`, cells, budget, scope);
    sheets.push({ name: textOf(table.name), ...sheet, truncated: sheet.truncated || partial });
  }
  return { sheets, unread };
}

async function readTable(
  api: FeishuApi,
  path: string,
  cells: CellContext,
  budget: CellBudget,
  scope: CallScope,
): Promise<{ columns: string[]; rows: string[][]; truncated: boolean }> {
  const fields = await allPages(async (pageToken) => {
    const query = { page_size: 100, page_token: pageToken };
    const request = { route: "bitable-fields", path: `${path}/fields`, query } as const;
    return pageOf(await api.data(request, scope), "items");
  });
  const columns = fields.map(readField);
  const names = columns.map(({ name }) => name);
  if (budget.exhausted) return { columns: names, rows: [], truncated: true };
  let records = await readRecords(api, path, scope);
  // 边读边改时数量会对不上，再读一遍通常就好了；仍然对不上就说明没读全。
  if (!records.complete && !records.capped) records = await readRecords(api, path, scope);
  const rows = records.values.map((values) =>
    withUnchecked(
      columns.map((field) => bitableCell(valueOf(values, field), field, cells)),
      columns,
      cells.labels.no,
    ),
  );
  budget.spend(rows);
  return { columns: names, rows, truncated: !records.complete };
}

/**
 * 没有点过的勾选框，平台不返回这一格；留空的话按“否”就数不到它们。整行都空的是占位行，
 * 不补，否则会被算成一条记录。
 */
function withUnchecked(
  row: string[],
  columns: readonly BitableField[],
  unchecked: string,
): string[] {
  if (row.every((text) => !text)) return row;
  return row.map((text, column) =>
    text === "" && columns[column]!.type === CHECKBOX ? unchecked : text,
  );
}

function valueOf(values: Record<string, unknown>, { name }: BitableField): unknown {
  return Object.hasOwn(values, name) ? values[name] : null;
}

async function readRecords(api: FeishuApi, path: string, scope: CallScope) {
  const values: Array<Record<string, unknown>> = [];
  let total = 0;
  const pages = eachPage(async (pageToken) => {
    const data = await api.data(
      {
        route: "bitable-records",
        method: "POST",
        path: `${path}/records/search`,
        query: { page_size: 500, page_token: pageToken, user_id_type: "open_id" },
        body: {},
      },
      scope,
    );
    total = countOf(data.total);
    return pageOf(data, "items");
  });
  for await (const items of pages) {
    values.push(...items.map((item) => fieldsOf(fieldsOf(item).fields)));
    if (values.length >= MAX_ROWS) break;
  }
  const kept = values.slice(0, MAX_ROWS);
  return { values: kept, complete: kept.length === total, capped: values.length >= MAX_ROWS };
}
