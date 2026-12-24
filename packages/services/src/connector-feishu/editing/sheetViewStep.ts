import { randomBytes } from "node:crypto";
import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditCondition,
  EditStepPlace,
  PreparedChange,
} from "#src/connectors/editingData.js";
import { fieldsOf, listOf, optionalText, textOf } from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { columnName } from "../spreadsheet.js";
import {
  digestOf,
  prepared,
  skipAll,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import { filterOf, type ColumnFilter } from "./sheetFilters.js";
import {
  headOf,
  mapColumns,
  readSheet,
  readSheetInfo,
  readTop,
  type ThenColumn,
} from "./sheetGrid.js";
import { filterPlace, freeName, written } from "./viewPlaces.js";

type AddView = Extract<EditChange, { action: "add-view" }>;

/** 几步用同一份：先建视图，再一列一列设条件；at 是这一步设哪一列。 */
interface ViewRequest {
  grid: string;
  /** 自己定的编号，平台不会建出两个。 */
  view: string;
  name: string;
  /** 表头那一行；平台的筛选范围里第一行不参与筛选。 */
  header: number;
  range: string;
  columns: readonly ThenColumn[];
  filters: ColumnFilter[];
  at: number;
}

type RemoveRequest = Pick<ViewRequest, "grid" | "view" | "name">;

const MAX_NAME = 100;

/** 电子表格的筛选视图自己进去才看得到，不影响别人。 */
export async function prepareSheetView(
  target: EditTarget,
  { gridId, columns: then, name, conditions }: AddView,
): Promise<PreparedChange> {
  const { info, body, first, map } = await readSheet(target, gridId, then);
  const spot = { kind: "grid", grid: info.name } as const;
  const refused = (reason: "column-changed" | "refused") =>
    prepared([], [skipPlace(0, { spot, columnId: null }, reason)]);
  // 没有表头时，第一行数据会一直留在上面。
  if (first === 1) return refused("refused");
  const byColumn = new Map<string, EditCondition[]>();
  for (const condition of conditions)
    byColumn.set(condition.columnId, [...(byColumn.get(condition.columnId) ?? []), condition]);
  const columns: ThenColumn[] = [];
  const filters: ColumnFilter[] = [];
  for (const [columnId, tests] of byColumn) {
    const column = map.now(columnId);
    if (!column) return refused("column-changed");
    const filter = filterOf(column.id, tests, body, column.index);
    if (!filter) return refused("refused");
    columns.push({ id: column.id, name: column.name });
    filters.push(filter);
  }
  const taken = new Set((await readViews(target, info.id)).map((view) => view.name));
  const header = first - 1;
  const request: Omit<ViewRequest, "at"> = {
    grid: info.id,
    view: randomBytes(5).toString("hex"),
    name: freeName(name.slice(0, MAX_NAME - 5), taken),
    header,
    range: `${info.id}!A${header}:${columnName(info.columns)}${info.rows}`,
    columns,
    filters,
  };
  const place: EditStepPlace = {
    item: 0,
    columnId: null,
    spot,
    place: null,
    before: null,
    after: request.name,
    restore: null,
    undoable: true,
  };
  return prepared([
    stepOf("filter-view-create", { ...request, at: 0 }, [place]),
    ...filters.map((_, at) => ({
      ...stepOf("filter-view-condition", { ...request, at }, [place]),
      followsPrevious: true as const,
    })),
  ]);
}

const viewsPath = ({ document }: EditTarget, sheet: string) =>
  `/sheets/v3/spreadsheets/${document}/sheets/${tokenOf(sheet)}/filter_views`;

async function readViews(target: EditTarget, sheet: string) {
  const path = `${viewsPath(target, sheet)}/query`;
  const data = await target.api.data({ route: "sheet-filter-views", path }, target.scope);
  return listOf(data.items ?? []).map((item) => {
    const { filter_view_id: id, filter_view_name: name } = fieldsOf(item);
    return { id: tokenOf(id), name: textOf(name) };
  });
}

async function readFilters(target: EditTarget, sheet: string, view: string) {
  const path = `${viewsPath(target, sheet)}/${tokenOf(view)}/conditions/query`;
  const data = await target.api.data({ route: "sheet-filter-views", path }, target.scope);
  return listOf(data.items ?? []).map((item): ColumnFilter => {
    const { condition_id, filter_type, compare_type, expected } = fieldsOf(item);
    const compare = optionalText(compare_type);
    return {
      condition_id: textOf(condition_id),
      filter_type: textOf(filter_type),
      ...(compare ? { compare_type: compare } : {}),
      expected: listOf(expected ?? []).map(String),
    };
  });
}

/** 筛选按列号设：有人插了列、挪了表头，就会筛到别的列上。 */
async function assertSameColumns(
  target: EditTarget,
  { grid, columns, header }: ViewRequest,
): Promise<void> {
  const info = await readSheetInfo(target, grid);
  const head = headOf(info, (await readTop(target, info)).rows);
  const map = mapColumns(head, columns);
  if (head.first !== header + 1 || columns.some(({ id }) => map.now(id)?.id !== id))
    throw new ConnectorError("conflict");
}

export const filterViewCreateStep: EditOperation<ViewRequest> = {
  async ready(target, request) {
    const { grid, view, name, range } = request;
    const views = await readViews(target, grid);
    if (views.some((one) => one.name === name)) throw new ConnectorError("conflict");
    await assertSameColumns(target, request);
    return { ids: { sheet: grid }, body: { filter_view_id: view, filter_view_name: name, range } };
  },
  receiptOf: (_data, { view }) => view,
  async check(target, { grid, view }) {
    const found = (await readViews(target, grid)).find(({ id }) => id === view);
    return { places: [found ? written(found.name) : { state: "as-before" }], receipt: view };
  },
  async undo(target, { grid, view, name, filters }, step) {
    const found = (await readViews(target, grid)).find(({ id }) => id === view);
    if (!found) return skipAll(step, "gone");
    const ours = new Set(filters.map(digestOf));
    const now = await readFilters(target, grid, view);
    if (found.name !== name || now.some((filter) => !ours.has(digestOf(filter))))
      return skipAll(step, "changed-by-others");
    const removal: RemoveRequest = { grid, view, name };
    const place: EditStepPlace = {
      item: 0,
      columnId: null,
      spot: step.places[0]!.spot,
      place: null,
      before: name,
      after: null,
      restore: null,
      undoable: false,
    };
    return prepared([stepOf("filter-view-remove", removal, [place])]);
  },
};

export const filterViewConditionStep: EditOperation<ViewRequest> = {
  async ready(target, request) {
    const { grid, view, name, filters, at } = request;
    const views = await readViews(target, grid);
    if (!views.some((one) => one.id === view && one.name === name))
      throw new ConnectorError("conflict");
    await assertSameColumns(target, request);
    return { ids: { sheet: grid, view }, body: filters[at] };
  },
  async check(target, { grid, view, name, filters, at }) {
    const views = await readViews(target, grid);
    const wanted = filters[at]!;
    if (!views.some(({ id }) => id === view)) return { places: [{ state: "gone" }], receipt: view };
    const filter = (await readFilters(target, grid, view)).find(
      ({ condition_id: id }) => id === wanted.condition_id,
    );
    return { places: [filterPlace(filter, wanted, name)], receipt: view };
  },
  /** 退回整件事从第一步退，见 filterViewCreateStep。 */
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};

export const filterViewRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { grid, view, name }) {
    const now = (await readViews(target, grid)).find(({ id }) => id === view);
    if (now?.name !== name) throw new ConnectorError("conflict");
    return { ids: { sheet: grid, view } };
  },
  async check(target, { grid, view }, step) {
    const exists = (await readViews(target, grid)).some(({ id }) => id === view);
    return { places: [exists ? { state: "as-before" } : written("")], receipt: step.receipt };
  },
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};
