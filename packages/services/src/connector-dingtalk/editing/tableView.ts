import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type { EditChange, EditPlaceNow, PreparedChange } from "../../connectors/editingData.js";
import {
  isObject,
  type JsonObject,
  optionalText,
  requireId,
  requireList,
  requireObject,
} from "../shape.js";
import { digestOfValue, notUndoable, prepared, skip, skipPlace, unusedName } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import { toViewFilter } from "./tableFilter.js";
import { readDataTable, readFields, tableData } from "./tableRecords.js";

/** AI 表格的筛选视图：新建一个，所有人都看得到；不改别的视图。 */
export const TABLE_VIEW = "table.view";
export const TABLE_UNVIEW = "table.unview";

const createSchema = z.object({
  tableId: z.string(),
  name: z.string(),
  filter: z.array(z.record(z.string(), z.unknown())),
  /** 条件用到的列和它的类型，建之前变了就不建。 */
  fields: z.array(z.object({ id: z.string(), type: z.string() })),
});
type CreateRequest = z.infer<typeof createSchema>;

type AddView = Extract<EditChange, { action: "add-view" }>;

export async function prepareAddTableView(
  scope: EditScope,
  { gridId, name, conditions }: AddView,
): Promise<PreparedChange> {
  const table = await readDataTable(scope, gridId);
  const spot = { kind: "grid", grid: table.name } as const;
  const wanted = conditions.flatMap((condition) => {
    const field = table.fields.find(({ id }) => id === condition.columnId);
    return field ? [{ ...condition, field }] : [];
  });
  if (wanted.length < conditions.length) return prepared([], [skip(0, spot, "column-changed")]);
  const filter = toViewFilter(wanted);
  if (!filter) return prepared([], [skip(0, spot, "refused")]);
  const views = await readViews(scope, gridId);
  const request: CreateRequest = {
    tableId: gridId,
    name: unusedName(
      name,
      views.map((view) => view.name),
    ),
    filter,
    fields: wanted.map(({ field: { id, type } }) => ({ id, type })),
  };
  return {
    steps: [
      {
        request: encodeRequest(TABLE_VIEW, request),
        grant: "edit",
        resend: "never",
        places: [
          {
            item: 0,
            columnId: null,
            spot,
            place: null,
            before: null,
            after: request.name,
            restore: null,
            undoable: true,
          },
        ],
      },
    ],
    skipped: [],
    affectsEveryone: true,
  };
}

interface View {
  id: string;
  name: string;
  /** 平台存下来的条件，外形没有写明，只用来看提到了哪些列。 */
  filter: string;
  digest: string;
}

async function readViews(scope: EditScope, tableId: string): Promise<View[]> {
  const data = await tableData(scope, "get_views", { tableId });
  return requireList(data, "views").map((value) => {
    const view = requireObject(value);
    const { viewName, filter, sort, group, visibleFieldIds } = view;
    return {
      id: requireId(view, "viewId"),
      name: typeof viewName === "string" ? viewName : "",
      filter: JSON.stringify(filter ?? null),
      digest: digestOfValue([viewName, filter, sort, group, visibleFieldIds]),
    };
  });
}

const receiptSchema = z.object({ id: z.string(), digest: z.string().nullable() });
type Receipt = z.infer<typeof receiptSchema>;

const readReceipt = (receipt: string | null): Receipt | null =>
  receipt === null ? null : receiptSchema.parse(JSON.parse(receipt));

/** 视图名在一张表里不重复，没有回执时按名字找。 */
const findView = (views: readonly View[], name: string, receipt: Receipt | null) =>
  views.find((view) => (receipt ? view.id === receipt.id : view.name === name));

export const tableView = defineStep<CreateRequest>(createSchema, {
  async apply(scope, { tableId, name, filter, fields }, send) {
    const now = await readFields(scope, tableId);
    const same = fields.every(({ id, type }) =>
      now.some((field) => field.id === id && field.type === type),
    );
    if (!same || findView(await readViews(scope, tableId), name, null))
      throw new ConnectorError("conflict");
    return toApplied(
      await send("aitable", "create_view", {
        baseId: scope.nodeId,
        tableId,
        viewType: "Grid",
        viewName: name,
        config: { filter },
      }),
      createdView,
    );
  },
  async check(scope, { tableId, name, fields }, { receipt }) {
    const known = readReceipt(receipt);
    const view = findView(await readViews(scope, tableId), name, known);
    if (!view) return { places: [{ state: known ? "gone" : "as-before" }], receipt };
    // 条件没有设上的视图会把所有记录都露出来，不能当成建好了。
    const complete = fields.every(({ id }) => view.filter.includes(id));
    const now: EditPlaceNow = complete
      ? { state: "as-written", shown: view.name, place: null, mark: null }
      : { state: "different", shown: view.name };
    return {
      places: [now],
      receipt: JSON.stringify({ id: view.id, digest: view.digest } satisfies Receipt),
    };
  },
  async undo(scope, { tableId, name }, step) {
    const known = readReceipt(step.receipt);
    const view = findView(await readViews(scope, tableId), name, known);
    const place = step.places[0]!;
    if (!view) return prepared([], [skipPlace(0, place, "gone")]);
    if (known?.digest && known.digest !== view.digest)
      return prepared([], [skipPlace(0, place, "changed-by-others")]);
    const request: DeleteRequest = { tableId, id: view.id, digest: view.digest };
    return {
      steps: [
        {
          request: encodeRequest(TABLE_UNVIEW, request),
          grant: "edit",
          resend: "same-result",
          places: [{ ...place, item: 0, before: view.name, after: null, undoable: false }],
        },
      ],
      skipped: [],
      affectsEveryone: true,
    };
  },
});

/** 取不出编号也不能抛错：已经发出去了，核对时按名字找。 */
function createdView({ data }: JsonObject): string | null {
  const id = isObject(data) ? optionalText(data, "viewId") : null;
  return id ? JSON.stringify({ id, digest: null } satisfies Receipt) : null;
}

const deleteSchema = z.object({ tableId: z.string(), id: z.string(), digest: z.string() });
type DeleteRequest = z.infer<typeof deleteSchema>;

/** 删掉自己建的视图。 */
export const tableUnview = defineStep<DeleteRequest>(deleteSchema, {
  async apply(scope, { tableId, id, digest }, send) {
    const view = findView(await readViews(scope, tableId), "", { id, digest });
    if (view?.digest !== digest) throw new ConnectorError("conflict");
    return toApplied(
      await send("aitable", "delete_view", {
        baseId: scope.nodeId,
        tableId,
        viewId: id,
        confirm: true,
      }),
    );
  },
  async check(scope, { tableId, id, digest }, { receipt }) {
    const isThere = findView(await readViews(scope, tableId), "", { id, digest });
    const now: EditPlaceNow = isThere
      ? { state: "as-before" }
      : { state: "as-written", shown: "", place: null, mark: null };
    return { places: [now], receipt };
  },
  undo: async (_scope, _request, step) => notUndoable(step.places),
});
