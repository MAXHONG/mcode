import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
} from "../../connectors/editingData.js";
import { formatArea } from "../csvPage.js";
import {
  isObject,
  type JsonObject,
  optionalText,
  requireList,
  requireObject,
  requireText,
} from "../shape.js";
import { digestOfValue, notUndoable, prepared, skip, skipPlace, unusedName } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import { toCriterion } from "./sheetFilter.js";
import {
  cellAt,
  hasColumns,
  mapColumns,
  readSheet,
  readSheetHead,
  readSheetInfo,
} from "./sheetGrid.js";

/** 在线表格的筛选视图：新建一个，不动现在的筛选，也不动别人的视图。 */
export const SHEET_VIEW = "sheet.view";
export const SHEET_UNVIEW = "sheet.unview";

const createSchema = z.object({
  gridId: z.string(),
  columns: z.array(z.object({ id: z.string(), name: z.string() })),
  name: z.string(),
  range: z.string(),
  criteria: z.array(z.record(z.string(), z.unknown())),
});
type CreateRequest = z.infer<typeof createSchema>;

type AddView = Extract<EditChange, { action: "add-view" }>;

export async function prepareAddView(
  scope: EditScope,
  { gridId, columns: then, name, conditions }: AddView,
): Promise<PreparedChange> {
  const sheet = await readSheet(scope, gridId);
  const map = mapColumns(sheet, then);
  const { info, columns, first, body } = sheet;
  const spot = { kind: "grid", grid: info.name } as const;
  const known = conditions.flatMap((condition) => {
    const column = map.now(condition.columnId);
    return column === null ? [] : [{ column, condition }];
  });
  if (known.length < conditions.length) return prepared([], [skip(0, spot, "column-changed")]);
  // 筛选范围的第一行总是当成表头；没有表头，第一条数据就永远筛不掉。
  if (first === 1 || !info.area || body.length === 0)
    return prepared([], [skip(0, spot, "read-only")]);
  const criteria = [...Map.groupBy(known, ({ column }) => column)].map(([column, own]) =>
    toCriterion(
      column,
      own.map(({ condition }) => condition),
      body.map((row) => cellAt(row, column)),
    ),
  );
  const request: CreateRequest = {
    gridId,
    columns,
    name: unusedName(
      name,
      (await readViews(scope, gridId)).map((view) => view.name),
    ),
    range: formatArea({ ...info.area, top: first - 1 }),
    criteria,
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
    {
      request: encodeRequest(SHEET_VIEW, request),
      grant: "edit",
      resend: "never",
      places: [place],
    },
  ]);
}

interface View {
  id: string;
  name: string;
  criteria: JsonObject;
  /** 名字、范围和条件，用来看有没有人改过。 */
  digest: string;
}

async function readViews(scope: EditScope, gridId: string): Promise<View[]> {
  const body = await scope.read("sheet", "get_filter_views", {
    nodeId: scope.nodeId,
    sheetId: gridId,
  });
  return requireList({ list: body.filterViews ?? [] }, "list")
    .map(requireObject)
    .map((view) => {
      const { name, range } = view;
      const criteria = isObject(view.criteria) ? view.criteria : {};
      return {
        id: requireText(view, "id"),
        name: typeof name === "string" ? name : "",
        criteria,
        digest: digestOfValue([name, range, criteria]),
      };
    });
}

const receiptSchema = z.object({ id: z.string(), digest: z.string().nullable() });
type Receipt = z.infer<typeof receiptSchema>;

function readReceipt(receipt: string | null): Receipt | null {
  return receipt === null ? null : receiptSchema.parse(JSON.parse(receipt));
}

const toReceipt = (receipt: Receipt) => JSON.stringify(receipt);

/** 名字是建之前挑的、没有人用过的，没有回执时也能靠它找到。 */
const findView = (views: readonly View[], name: string, receipt: Receipt | null) =>
  views.find((view) => (receipt ? view.id === receipt.id : view.name === name));

export const sheetView = defineStep<CreateRequest>(createSchema, {
  async apply(scope, request, send) {
    const { gridId, columns, name, range, criteria } = request;
    const head = await readSheetHead(scope, await readSheetInfo(scope, gridId));
    const views = await readViews(scope, gridId);
    if (!hasColumns(head, columns) || findView(views, name, null))
      throw new ConnectorError("conflict");
    return toApplied(
      await send("sheet", "create_filter_view", {
        nodeId: scope.nodeId,
        sheetId: gridId,
        name,
        range,
        criteria,
      }),
      (body) => {
        const id = optionalText(body, "id");
        return id ? toReceipt({ id, digest: null }) : null;
      },
    );
  },
  async check(scope, request, { receipt }) {
    const known = readReceipt(receipt);
    const view = findView(await readViews(scope, request.gridId), request.name, known);
    if (!view) return { places: [{ state: known ? "gone" : "as-before" }], receipt };
    // 条件没有设上的视图会把所有行都露出来，不能当成建好了。
    const complete = request.criteria.every(({ column }) =>
      Object.hasOwn(view.criteria, String(column)),
    );
    const now: EditPlaceNow = complete
      ? { state: "as-written", shown: view.name, place: null, mark: null }
      : { state: "different", shown: view.name };
    return { places: [now], receipt: toReceipt({ id: view.id, digest: view.digest }) };
  },
  async undo(scope, { gridId, name }, step) {
    const known = readReceipt(step.receipt);
    const view = findView(await readViews(scope, gridId), name, known);
    const place = step.places[0]!;
    if (!view) return prepared([], [skipPlace(0, place, "gone")]);
    if (known?.digest && known.digest !== view.digest)
      return prepared([], [skipPlace(0, place, "changed-by-others")]);
    const request: DeleteRequest = { gridId, id: view.id, digest: view.digest };
    return prepared([
      {
        request: encodeRequest(SHEET_UNVIEW, request),
        grant: "edit",
        resend: "same-result",
        places: [
          { ...place, item: 0, before: view.name, after: null, restore: null, undoable: false },
        ],
      },
    ]);
  },
});

const deleteSchema = z.object({ gridId: z.string(), id: z.string(), digest: z.string() });
type DeleteRequest = z.infer<typeof deleteSchema>;

/** 删掉自己建的视图。 */
export const sheetUnview = defineStep<DeleteRequest>(deleteSchema, {
  async apply(scope, { gridId, id, digest }, send) {
    const view = findView(await readViews(scope, gridId), "", { id, digest });
    if (view?.digest !== digest) throw new ConnectorError("conflict");
    return toApplied(
      await send("sheet", "delete_filter_view", {
        nodeId: scope.nodeId,
        sheetId: gridId,
        filterViewId: id,
      }),
    );
  },
  async check(scope, { gridId, id, digest }, { receipt }) {
    const views = await readViews(scope, gridId);
    const now: EditPlaceNow = findView(views, "", { id, digest })
      ? { state: "as-before" }
      : { state: "as-written", shown: "", place: null, mark: null };
    return { places: [now], receipt };
  },
  undo: async (_scope, _request, step) => notUndoable(step.places),
});
