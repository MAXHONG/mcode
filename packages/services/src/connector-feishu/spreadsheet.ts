import { ConnectorError } from "@mcode/shared";
import type { RemoteSheet } from "#src/library/remote.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { labelsOf, type FeishuLabels } from "./labels.js";
import type { CellRange } from "./markdownText.js";
import { countOf, fieldsOf, listOf, optionalText, platformChanged, textOf } from "./payload.js";
import { tokenOf } from "./remoteIds.js";
import { CellBudget, MAX_ROWS, type TableContent } from "./tableContent.js";

/** 超过这么多列的表很少见，读出来资料库也放不下。 */
export const MAX_COLUMNS = 200;
/** 平台一次最多返回 10 MB；按这个数量分段，遇到长文字再减半。 */
const CELLS_PER_REQUEST = 50_000;
const ROWS_PER_REQUEST = 2_000;

interface SheetInfo {
  id: string;
  name: string;
  hidden: boolean;
  rows: number;
  columns: number;
  merges: CellRange[];
}

/** 整个电子表格；only 给出时只读其中一张（嵌在文档里的）。 */
export async function readSpreadsheet(
  api: FeishuApi,
  spreadsheet: string,
  scope: CallScope,
  only?: string,
): Promise<TableContent> {
  const { brand } = await api.account(scope);
  const labels = labelsOf(brand);
  const path = `/sheets/v3/spreadsheets/${spreadsheet}/sheets/query`;
  const { sheets: items } = await api.data({ route: "sheet-list", path }, scope);
  const listed = listOf(items)
    .map(fieldsOf)
    .filter((sheet) => only === undefined || sheet.sheet_id === only)
    .toSorted((a, b) => countOf(a.index ?? 0) - countOf(b.index ?? 0));
  const budget = new CellBudget();
  const sheets: RemoteSheet[] = [];
  let unread = 0;
  for (const item of listed) {
    if (item.resource_type !== undefined && item.resource_type !== "sheet") {
      // 工作表位置上放的是多维表格或平台没有开放的类型：接口不给内容，只能说明没读到。
      unread++;
      sheets.push({
        name: textOf(item.title),
        rows: [],
        hidden: item.hidden === true,
        truncated: true,
      });
      continue;
    }
    const info = readInfo(item);
    const grid = await readGrid(api, spreadsheet, info, labels, budget, scope);
    unread += grid.unread;
    sheets.push({
      name: info.name,
      rows: grid.rows,
      merges: info.merges
        .filter(({ top }) => top < grid.rows.length)
        .map((range) => ({ ...range, bottom: Math.min(range.bottom, grid.rows.length - 1) })),
      hidden: info.hidden,
      truncated: grid.truncated,
    });
  }
  return { sheets, unread };
}

function readInfo(sheet: Record<string, unknown>): SheetInfo {
  const grid = fieldsOf(sheet.grid_properties);
  return {
    id: tokenOf(sheet.sheet_id),
    name: textOf(sheet.title),
    hidden: sheet.hidden === true,
    rows: countOf(grid.row_count),
    columns: countOf(grid.column_count),
    merges: listOf(sheet.merges ?? []).map((item) => {
      const range = fieldsOf(item);
      return {
        top: countOf(range.start_row_index),
        bottom: countOf(range.end_row_index),
        left: countOf(range.start_column_index),
        right: countOf(range.end_column_index),
      };
    }),
  };
}

async function readGrid(
  api: FeishuApi,
  spreadsheet: string,
  info: SheetInfo,
  labels: FeishuLabels,
  budget: CellBudget,
  scope: CallScope,
): Promise<{ rows: string[][]; truncated: boolean; unread: number }> {
  const columns = Math.min(info.columns, MAX_COLUMNS);
  // 表头之外还能放 MAX_ROWS 行。
  const lastRow = Math.min(info.rows, MAX_ROWS + 1);
  let truncated = info.columns > columns || info.rows > lastRow;
  if (columns === 0) return { rows: [], truncated, unread: 0 };
  let unread = 0;
  const cell = (value: unknown) =>
    sheetCell(value, labels, () => {
      unread++;
    });
  const rows: string[][] = [];
  let size = Math.max(1, Math.min(ROWS_PER_REQUEST, Math.floor(CELLS_PER_REQUEST / columns)));
  while (rows.length < lastRow) {
    if (budget.exhausted) {
      truncated = true;
      break;
    }
    const count = Math.min(size, lastRow - rows.length);
    let values: unknown[][];
    try {
      values = await readRange(api, spreadsheet, info.id, rows.length, count, columns, scope);
    } catch (error) {
      const tooLarge = error instanceof ConnectorError && error.code === "document-too-large";
      if (!tooLarge || count === 1) throw error;
      size = Math.ceil(count / 2);
      continue;
    }
    const read = Array.from({ length: count }, (_, row) => (values[row] ?? []).map(cell));
    budget.spend(read);
    rows.push(...read);
  }
  while (rows.length > 0 && rows.at(-1)!.every((text) => !text.trim())) rows.pop();
  return { rows, truncated, unread };
}

async function readRange(
  api: FeishuApi,
  spreadsheet: string,
  sheet: string,
  start: number,
  count: number,
  columns: number,
  scope: CallScope,
): Promise<unknown[][]> {
  const range = `${sheet}!A${start + 1}:${columnName(columns)}${start + count}`;
  const data = await api.data(
    {
      route: "sheet-values",
      path: `/sheets/v2/spreadsheets/${spreadsheet}/values/${encodeURIComponent(range)}`,
      query: {
        valueRenderOption: "FormattedValue",
        // 不写这一项，日期会变成从 1899 年算起的天数。
        dateTimeRenderOption: "FormattedString",
        user_id_type: "open_id",
      },
    },
    scope,
  );
  const answer = fieldsOf(data.valueRange);
  if (answer.majorDimension !== undefined && answer.majorDimension !== "ROWS")
    throw platformChanged();
  if (!("values" in answer) && !("range" in answer)) throw platformChanged();
  const rows = listOf(answer.values ?? []);
  if (rows.length > count) throw platformChanged();
  return rows.map((row) => listOf(row ?? []));
}

/** 1 是 A，27 是 AA。 */
export function columnName(column: number): string {
  let name = "";
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** 单元格可能是文字、数字、一段富文本，或者图片、附件这类对象。 */
export function sheetCell(value: unknown, labels: FeishuLabels, onUnread: () => void): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(Number(value.toPrecision(15)));
  if (typeof value === "boolean") return value ? labels.yes : labels.no;
  if (Array.isArray(value)) return value.map((part) => sheetCell(part, labels, onUnread)).join("");
  const { text, type, fileToken } = fieldsOf(value);
  const label = typeof text === "string" ? text : "";
  // 图片也带 text，只是空的；附件的 text 是文件名。两种都带文件标识，内容没有读。
  const isFile = optionalText(fileToken) !== null;
  const isPlain = typeof text === "string" && (label !== "" || PLAIN_SEGMENTS.has(type));
  if (isFile || !isPlain) onUnread();
  return label;
}

/** 本来就可能是空文字的几种；其他类型没有文字，说明有内容没读出来。 */
const PLAIN_SEGMENTS: ReadonlySet<unknown> = new Set([undefined, "text", "url", "mention"]);
