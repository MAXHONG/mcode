import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditCondition,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
} from "#src/connectors/editingData.js";
import { allPages, fieldsOf, listOf, optionalText, pageOf, textOf } from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { beijingTime, isUnwritable, type Unwritable } from "./editValues.js";
import {
  digestOf,
  prepared,
  skipAll,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import {
  allRecords,
  readTable,
  valueIn,
  type DataTable,
  type TableColumn,
} from "./tableRecords.js";
import { filterPlace, freeName, written } from "./viewPlaces.js";

type AddView = Extract<EditChange, { action: "add-view" }>;

/** 平台的筛选条件；值是 JSON 文字。 */
interface PlatformFilter {
  conjunction: "and" | "or";
  conditions: Array<{ field_id: string; operator: string; value: string }>;
}

/** 两步用同一份：第一步建，第二步设条件，退回时要知道整件事的样子。 */
export interface ViewRequest {
  table: string;
  name: string;
  filter: PlatformFilter;
}

interface RemoveRequest {
  table: string;
  view: string;
  name: string;
}

const MAX_NAME = 100;
const DAY_MS = 24 * 60 * 60_000;

/** 飞书多维表格的视图大家都看得到。 */
export async function prepareTableView(
  target: EditTarget,
  { gridId, name, conditions }: AddView,
): Promise<PreparedChange> {
  const table = await readTable(target, gridId);
  const spot = { kind: "grid", grid: table.name } as const;
  const filter = await filterFor(target, table, conditions);
  if (isUnwritable(filter))
    return prepared([], [skipPlace(0, { spot, columnId: null }, filter.reason)]);
  const taken = new Set((await readViews(target, table.id)).map((view) => view.name));
  // 平台不收方括号，也不收重名。
  const wanted = name
    .replaceAll("[", "（")
    .replaceAll("]", "）")
    .slice(0, MAX_NAME - 5);
  const request: ViewRequest = { table: table.id, name: freeName(wanted, taken), filter };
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
  const create = stepOf("view-create", request, [place]);
  if (filter.conditions.length === 0) return prepared([create], [], true);
  const fill = { ...stepOf("view-filter", request, [place]), followsPrevious: true as const };
  return prepared([create, fill], [], true);
}

async function filterFor(
  target: EditTarget,
  table: DataTable,
  conditions: readonly EditCondition[],
): Promise<PlatformFilter | Unwritable> {
  const filter: PlatformFilter = { conjunction: "and", conditions: [] };
  for (const condition of conditions) {
    const column = table.columns.find(({ id }) => id === condition.columnId);
    if (!column) return { reason: "column-changed" };
    const translated = await translate(target, table, column, condition);
    if (!translated) return { reason: "refused" };
    // 平台整个视图只有一种连接方式，“或”只能单独用。
    if (translated.length > 1 && conditions.length > 1) return { reason: "refused" };
    if (translated.length > 1) filter.conjunction = "or";
    for (const [operator, value] of translated)
      filter.conditions.push({ field_id: column.id, operator, value: JSON.stringify(value) });
  }
  return filter;
}

type Translated = Array<readonly [operator: string, value: string[]]>;

/** 换成平台的条件；几个之间是“或”。表达不了的为 null。 */
async function translate(
  target: EditTarget,
  table: DataTable,
  column: TableColumn,
  { test, values }: EditCondition,
): Promise<Translated | null> {
  if (test === "empty") return column.type === "flag" ? null : [["isEmpty", []]];
  if (test === "not-empty") return column.type === "flag" ? null : [["isNotEmpty", []]];
  const [first] = values;
  if (first === undefined) return null;
  const each = (operator: string): Translated => values.map((value) => [operator, [value]]);
  switch (column.type) {
    case "text":
    case "link":
      if (test === "is") return each("is");
      if (values.length > 1) return null;
      if (test === "is-not") return [["isNot", [first]]];
      if (test === "contains") return [["contains", [first]]];
      return test === "not-contains" ? [["doesNotContain", [first]]] : null;
    case "number": {
      if (values.some((value) => !value.trim() || !Number.isFinite(Number(value)))) return null;
      if (test === "is") return each("is");
      const operator = {
        "is-not": "isNot",
        "at-least": "isGreaterEqual",
        "at-most": "isLessEqual",
      };
      if (values.length > 1 || !Object.hasOwn(operator, test)) return null;
      return [[operator[test as keyof typeof operator], [first]]];
    }
    case "date": {
      const time = beijingTime(first.replaceAll("/", "-").slice(0, 10));
      if (time === null || values.length > 1) return null;
      // 平台只有“晚于”“早于”某一天，都不含当天。
      if (test === "is") return [["is", ["ExactDate", String(time)]]];
      if (test === "at-least") return [["isGreater", ["ExactDate", String(time - DAY_MS)]]];
      if (test === "at-most") return [["isLess", ["ExactDate", String(time + DAY_MS)]]];
      return null;
    }
    case "flag": {
      const { yes, no } = table.cells.labels;
      if (first !== yes && first !== no) return null;
      if (values.length > 1 || (test !== "is" && test !== "is-not")) return null;
      return [["is", [String((first === yes) === (test === "is"))]]];
    }
    case "option":
    case "options":
      return namesTest(test, values, column.options ?? [], (name) => name);
    case "people": {
      const people = await peopleIn(target, table, column);
      return namesTest(test, values, [...people.keys()], (id) => people.get(id)!);
    }
    case "other":
      return null;
  }
}

/** 选项和人：平台按整个选项、整个人比，“包含几个字”先换成名字里有这几个字的那些。 */
function namesTest(
  test: EditCondition["test"],
  values: readonly string[],
  all: readonly string[],
  nameOf: (one: string) => string,
): Translated | null {
  const partly = test === "contains" || test === "not-contains";
  const matched = all.filter((one) =>
    values.some((value) => (partly ? nameOf(one).includes(value) : nameOf(one) === value)),
  );
  if (matched.length === 0) return null;
  if (partly) return [[test === "contains" ? "contains" : "doesNotContain", matched]];
  if (test === "is") return matched.map((one) => ["is", [one]]);
  return test === "is-not" && matched.length === 1 ? [["isNot", matched]] : null;
}

/** 这一列里出现过的人，编号换成姓名：平台按编号筛。 */
async function peopleIn(
  target: EditTarget,
  table: DataTable,
  column: TableColumn,
): Promise<ReadonlyMap<string, string>> {
  const people = new Map<string, string>();
  for await (const record of allRecords(target, table.id))
    for (const item of [valueIn(record, column) ?? []].flat(2)) {
      const { id, name, en_name: english } = fieldsOf(item);
      people.set(textOf(id), optionalText(name) ?? optionalText(english) ?? "");
    }
  return people;
}

const viewsPath = ({ document }: EditTarget, table: string) =>
  `/bitable/v1/apps/${document}/tables/${tokenOf(table)}/views`;

async function readViews(target: EditTarget, table: string) {
  const views = await allPages(async (pageToken) => {
    const query = { page_size: 100, page_token: pageToken };
    const request = { route: "bitable-views", path: viewsPath(target, table), query } as const;
    return pageOf(await target.api.data(request, target.scope), "items");
  });
  return views.map((item) => {
    const { view_id: id, view_name: name } = fieldsOf(item);
    return { id: tokenOf(id), name: textOf(name) };
  });
}

/** 这个视图现在的筛选条件，只取比较要用的几项。 */
async function readFilter(target: EditTarget, table: string, view: string) {
  const path = `${viewsPath(target, table)}/${tokenOf(view)}`;
  const data = await target.api.data({ route: "bitable-views", path }, target.scope);
  const { filter_info: info } = fieldsOf(fieldsOf(data.view).property ?? {});
  if (!info) return null;
  const { conjunction, conditions } = fieldsOf(info);
  return {
    conjunction,
    conditions: listOf(conditions ?? []).map((item) => {
      const { field_id, operator, value } = fieldsOf(item);
      return { field_id, operator, value };
    }),
  };
}

/** 视图名在一张表里不重复，没有回执时按名字找。 */
async function findView(target: EditTarget, { table, name }: ViewRequest, receipt: string | null) {
  const views = await readViews(target, table);
  return views.find((view) => (receipt === null ? view.name === name : view.id === receipt));
}

export const viewCreateStep: EditOperation<ViewRequest> = {
  async ready(target, { table, name }) {
    const views = await readViews(target, table);
    if (views.some((view) => view.name === name)) throw new ConnectorError("conflict");
    return { ids: { table }, body: { view_name: name, view_type: "grid" } };
  },
  receiptOf: (data) => tokenOf(fieldsOf(data.view).view_id),
  async check(target, request, { receipt }) {
    const view = await findView(target, request, receipt);
    const place: EditPlaceNow = view
      ? written(view.name)
      : { state: receipt === null ? "as-before" : "gone" };
    return { places: [place], receipt: view?.id ?? receipt };
  },
  async undo(target, request, step) {
    const view = await findView(target, request, step.receipt);
    if (!view) return skipAll(step, "gone");
    const filter = await readFilter(target, request.table, view.id);
    const untouched = !filter?.conditions.length || digestOf(filter) === digestOf(request.filter);
    if (view.name !== request.name || !untouched) return skipAll(step, "changed-by-others");
    const { spot } = step.places[0]!;
    const removal: RemoveRequest = { table: request.table, view: view.id, name: view.name };
    const place: EditStepPlace = {
      item: 0,
      columnId: null,
      spot,
      place: null,
      before: view.name,
      after: null,
      restore: null,
      undoable: false,
    };
    return prepared([stepOf("view-remove", removal, [place])], [], true);
  },
};

export const viewFilterStep: EditOperation<ViewRequest> = {
  async ready(target, { table, name, filter }, previous) {
    const views = await readViews(target, table);
    const view = views.find(({ id }) => id === previous);
    if (view?.name !== name) throw new ConnectorError("conflict");
    return { ids: { table, view: view.id }, body: { property: { filter_info: filter } } };
  },
  async check(target, request, { previous }) {
    const view = await findView(target, request, previous);
    if (!view) return { places: [{ state: "gone" }], receipt: null };
    const filter = await readFilter(target, request.table, view.id);
    const now = filter?.conditions.length ? filter : null;
    return { places: [filterPlace(now, request.filter, view.name)], receipt: view.id };
  },
  /** 退回整件事从第一步退，见 viewCreateStep。 */
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};

export const viewRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { table, view, name }) {
    const now = (await readViews(target, table)).find(({ id }) => id === view);
    if (now?.name !== name) throw new ConnectorError("conflict");
    return { ids: { table, view } };
  },
  async check(target, { table, view }, step) {
    const exists = (await readViews(target, table)).some(({ id }) => id === view);
    return { places: [exists ? { state: "as-before" } : written("")], receipt: step.receipt };
  },
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};
