import { randomUUID } from "node:crypto";
import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { rowNameOf } from "../../connectors/gridRows.js";
import { type JsonObject, isObject, requireId, requireList } from "../shape.js";
import { chunk, prepared, preparedRemoval, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import { toPayload } from "./tableCells.js";
import {
  cellsOf,
  fieldSpot,
  getRecords,
  isRounded,
  markOf,
  readDataTable,
  readFields,
  RECORDS_PER_CALL,
  recordSpot,
  summaryOf,
  tableData,
  type TableField,
  type TableRecord,
} from "./tableRecords.js";
import {
  canWrite,
  type FieldWrite,
  fieldWrite,
  fieldWriteSchema,
  isRefusal,
  readValueContext,
  type Refusal,
  writeBack,
} from "./tableValues.js";

/** AI 表格加记录、删记录。 */
export const TABLE_ADD = "table.add";
export const TABLE_REMOVE = "table.remove";

const addSchema = z.object({
  tableId: z.string(),
  rows: z.array(z.object({ item: z.number(), cells: z.array(fieldWriteSchema) })),
  newOptions: z.array(z.object({ columnId: z.string(), name: z.string() })),
  /** 没有收到结果时，拿它问平台到底加了没有。 */
  token: z.string(),
});
type AddRequest = z.infer<typeof addSchema>;

const COLUMN_GONE: Refusal = { reason: "column-changed" };

type AddRows = Extract<EditChange, { action: "add-rows" }>;
type RemoveRows = Extract<EditChange, { action: "remove" }>;

export async function prepareAddRecords(
  scope: EditScope,
  { gridId, items, newOptions }: AddRows,
): Promise<PreparedChange> {
  const table = await readDataTable(scope, gridId);
  const { fields } = table;
  const context = await readValueContext(
    scope,
    table,
    items.map(({ values }) => values),
    newOptions,
  );
  const skipped: SkippedPlace[] = [];
  const added: NewRecord[] = [];
  for (const [item, { values }] of items.entries()) {
    const cells: FieldWrite[] = [];
    let bad: SkippedPlace | null = null;
    for (const [columnId, value] of Object.entries(values)) {
      if (value.kind === "empty") continue;
      const field = fields.find(({ id }) => id === columnId);
      const write = field ? fieldWrite(value, field, context) : COLUMN_GONE;
      if (isRefusal(write)) {
        const { reason, expects } = write;
        const spot = fieldSpot(table, undefined, field);
        bad = skip(item, spot, reason, { columnId, ...(expects ? { expects } : {}) });
        break;
      }
      if (write.written) cells.push(write);
    }
    const shown = fields.flatMap(({ id }) => cells.find(({ field }) => field === id)?.shown || []);
    const place: EditStepPlace = {
      item,
      columnId: null,
      spot: { ...recordSpot(table, undefined), name: rowNameOf(shown) },
      place: null,
      before: null,
      after: shown.join(" | "),
      restore: null,
      undoable: true,
    };
    if (bad) skipped.push(bad);
    // 一格都没有内容的记录，加了也认不出来。
    else if (cells.length === 0) skipped.push(skipPlace(item, place, "unchanged"));
    else added.push({ cells, place });
  }
  return prepared(addSteps(gridId, added, newOptions), skipped);
}

interface NewRecord {
  cells: FieldWrite[];
  place: EditStepPlace;
}

function addSteps(
  tableId: string,
  added: readonly NewRecord[],
  newOptions: AddRows["newOptions"],
): EditStep[] {
  return chunk(added, RECORDS_PER_CALL).map((group) => {
    const request: AddRequest = {
      tableId,
      rows: group.map(({ cells, place }) => ({ item: place.item, cells })),
      newOptions: [...newOptions],
      token: randomUUID(),
    };
    return {
      request: encodeRequest(TABLE_ADD, request),
      grant: "edit",
      resend: "never",
      places: group.map(({ place }) => place),
    };
  });
}

export const tableAdd = defineStep<AddRequest>(addSchema, {
  async apply(scope, { tableId, rows, newOptions, token }, send) {
    const fields = await readFields(scope, tableId);
    const same = rows.every(({ cells }) =>
      cells.every((cell) => canWrite(fields, cell, newOptions)),
    );
    if (!same) throw new ConnectorError("conflict");
    return toApplied(
      await send("aitable", "create_records", {
        baseId: scope.nodeId,
        tableId,
        records: rows.map(({ cells }) => ({ cells: toPayload(cells) })),
        clientToken: token,
      }),
      createdIds,
    );
  },
  async check(scope, request, step) {
    const found = await findAdded(scope, request, step.receipt);
    if (found.state !== "found")
      return { places: step.places.map(() => ({ state: found.state })), receipt: null };
    const { fields, rows } = found;
    const places = step.places.map(({ item }): EditPlaceNow => {
      const { record, isExact } = rows[request.rows.findIndex((row) => row.item === item)]!;
      if (!record) return { state: "gone" };
      const shown = summaryOf(fields, record);
      if (!isExact) return { state: "different", shown };
      return {
        state: "as-written",
        shown,
        place: { kind: "row", gridId: request.tableId, rowId: record.id },
        mark: markOf(fields, record),
      };
    });
    return { places, receipt: JSON.stringify(rows.map(({ id }) => id)) };
  },
  /** 只删自己加的、没有人动过的。 */
  async undo(scope, request, step) {
    const found = await findAdded(scope, request, step.receipt);
    const skipped: SkippedPlace[] = [];
    const removals: Removal[] = [];
    const fields = found.state === "found" ? found.fields : [];
    for (const [item, place] of step.places.entries()) {
      const index = request.rows.findIndex((row) => row.item === place.item);
      const now = found.state === "found" ? found.rows[index]! : null;
      const record = now?.record;
      if (!record) {
        const reason = found.state === "as-before" ? "unchanged" : "gone";
        skipped.push(skipPlace(item, place, reason));
      } else if (place.mark === null ? now.isExact : markOf(fields, record) === place.mark)
        removals.push({
          record,
          place: {
            ...place,
            item,
            place: { kind: "row", gridId: request.tableId, rowId: record.id },
            before: summaryOf(fields, record),
            after: null,
            restore: null,
            undoable: false,
          },
        });
      else skipped.push(skipPlace(item, place, "changed-by-others"));
    }
    return prepared(removeSteps(request.tableId, fields, removals), skipped);
  },
});

/** 新记录的编号；两种写法平台都用过。取不出来也不能抛错：已经发出去了。 */
function createdIds({ data }: JsonObject): string | null {
  const { newRecordIds, createdRecordIds } = isObject(data) ? data : {};
  const ids = newRecordIds ?? createdRecordIds;
  const isComplete =
    Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string");
  return isComplete ? JSON.stringify(ids) : null;
}

type Added =
  | { state: "as-before" | "unclear" }
  | {
      state: "found";
      fields: TableField[];
      /** 和 request.rows 一一对应。 */
      rows: Array<{ id: string; record: TableRecord | undefined; isExact: boolean }>;
    };

async function findAdded(
  scope: EditScope,
  request: AddRequest,
  receipt: string | null,
): Promise<Added> {
  const { tableId, rows, token } = request;
  let ids = receipt === null ? null : z.array(z.string()).parse(JSON.parse(receipt));
  if (!ids) {
    const data = await tableData(scope, "get_record_write_result", { tableId, clientToken: token });
    // 平台说不知道，不等于没有写进去；要不要再等由上层定，这一步不会重发。
    if (data.state !== "applied") return { state: "as-before" };
    ids = requireList(data, "recordIds").map((recordId) => requireId({ recordId }, "recordId"));
  }
  if (ids.length !== rows.length) return { state: "unclear" };
  const fields = await readFields(scope, tableId);
  const records = await getRecords(scope, tableId, ids);
  // 平台说明编号的先后不代表传入的先后：次序对得上的先认下，其余的按内容找，再剩下的就是变了的。
  const left = new Set(ids);
  const take = (id: string | undefined, cells: readonly FieldWrite[]) =>
    id !== undefined && holds(fields, records.get(id), cells) && left.delete(id) ? id : undefined;
  const inOrder = rows.map(({ cells }, index) => take(ids[index], cells));
  const taken = rows.map(
    ({ cells }, index) =>
      inOrder[index] ??
      take(
        [...left].find((id) => holds(fields, records.get(id), cells)),
        cells,
      ),
  );
  const rest = [...left];
  return {
    state: "found",
    fields,
    rows: taken.map((matched) => {
      const id = matched ?? rest.shift()!;
      return { id, record: records.get(id), isExact: matched !== undefined };
    }),
  };
}

function holds(
  fields: readonly TableField[],
  record: TableRecord | undefined,
  cells: readonly FieldWrite[],
): boolean {
  if (!record) return false;
  const now = cellsOf(fields, record);
  return cells.every(({ field: id, written }) => {
    const field = fields.find((one) => one.id === id);
    return (
      field !== undefined &&
      (now[id]?.text === written || isRounded(field, written, record.cells[id]))
    );
  });
}

const removeSchema = z.object({
  tableId: z.string(),
  rows: z.array(z.object({ recordId: z.string(), mark: z.string() })),
});
type RemoveRequest = z.infer<typeof removeSchema>;

interface Removal {
  record: TableRecord;
  place: EditStepPlace;
}

export async function prepareRemoveRecords(
  scope: EditScope,
  { items }: RemoveRows,
): Promise<PreparedChange> {
  const steps: EditStep[] = [];
  const skipped: SkippedPlace[] = [];
  const wanted = items.map(({ place, seen }, item) => {
    if (place.kind !== "row") throw new ConnectorError("invalid-request");
    return { item, seen, ...place };
  });
  for (const [tableId, rows] of Map.groupBy(wanted, ({ gridId }) => gridId)) {
    const table = await readDataTable(scope, tableId);
    const { fields } = table;
    const records = await getRecords(
      scope,
      tableId,
      rows.map(({ rowId }) => rowId),
    );
    const removals: Removal[] = [];
    for (const { item, seen, rowId } of rows) {
      const record = records.get(rowId);
      const spot = recordSpot(table, record);
      if (!record || markOf(fields, record) !== seen) {
        skipped.push(skip(item, spot, record ? "changed-by-others" : "gone"));
        continue;
      }
      const content = contentOf(fields, record);
      removals.push({
        record,
        place: {
          item,
          columnId: null,
          spot,
          place: { kind: "row", gridId: tableId, rowId },
          before: summaryOf(fields, record),
          after: null,
          restore: content && JSON.stringify(content),
          undoable: content !== null,
        },
      });
    }
    steps.push(...removeSteps(tableId, fields, removals));
  }
  return preparedRemoval(steps, skipped, LOST_WITH_RECORD);
}

/** 加回来的是新的一条：评论、别的表对它的关联、创建人和修改记录都没有了。 */
const LOST_WITH_RECORD = ["comments", "references", "history"] as const;

/** 重建这一条要写的每一格；有附件、富文本的重建不出来，整条都空着的不用重建。 */
function contentOf(fields: readonly TableField[], { cells }: TableRecord): FieldWrite[] | null {
  const content: FieldWrite[] = [];
  for (const field of fields) {
    const value = cells[field.id];
    if (field.derived || !cellsOf([field], { id: "", cells })[field.id]!.text) continue;
    const back = writeBack(value, field);
    if (!back) return null;
    content.push(back);
  }
  return content.length > 0 ? content : null;
}

function removeSteps(
  tableId: string,
  fields: readonly TableField[],
  removals: readonly Removal[],
): EditStep[] {
  return chunk(removals, RECORDS_PER_CALL).map((group) => {
    const request: RemoveRequest = {
      tableId,
      rows: group.map(({ record }) => ({ recordId: record.id, mark: markOf(fields, record) })),
    };
    return {
      request: encodeRequest(TABLE_REMOVE, request),
      grant: "edit",
      resend: "never",
      places: group.map(({ place }) => place),
    };
  });
}

const readRemoved = (scope: EditScope, { tableId, rows }: RemoveRequest) =>
  getRecords(
    scope,
    tableId,
    rows.map(({ recordId }) => recordId),
  );

export const tableRemove = defineStep<RemoveRequest>(removeSchema, {
  async apply(scope, request, send) {
    const { tableId, rows } = request;
    const fields = await readFields(scope, tableId);
    const records = await readRemoved(scope, request);
    const same = rows.every(({ recordId, mark }) => {
      const record = records.get(recordId);
      return record !== undefined && markOf(fields, record) === mark;
    });
    if (!same) throw new ConnectorError("conflict");
    return toApplied(
      await send("aitable", "delete_records", {
        baseId: scope.nodeId,
        tableId,
        recordIds: rows.map(({ recordId }) => recordId),
        confirm: true,
      }),
    );
  },
  async check(scope, request, { places, receipt }) {
    const fields = await readFields(scope, request.tableId);
    const records = await readRemoved(scope, request);
    return {
      places: places.map(({ place }): EditPlaceNow => {
        const { recordId, mark } = findRow(request, place);
        const record = records.get(recordId);
        if (!record) return { state: "as-written", shown: "", place: null, mark: null };
        return markOf(fields, record) === mark
          ? { state: "as-before" }
          : { state: "different", shown: summaryOf(fields, record) };
      }),
      receipt,
    };
  },
  /** 平台不能恢复删掉的记录，只能照原来的内容新建一条。 */
  async undo(scope, request, step) {
    const records = await readRemoved(scope, request);
    const skipped: SkippedPlace[] = [];
    const added: NewRecord[] = [];
    for (const [item, place] of step.places.entries()) {
      if (records.has(findRow(request, place.place).recordId))
        skipped.push(skipPlace(item, place, "unchanged"));
      else if (place.restore === null) skipped.push(skipPlace(item, place, "not-undoable"));
      else
        added.push({
          cells: z.array(fieldWriteSchema).parse(JSON.parse(place.restore)),
          place: {
            ...place,
            item,
            place: null,
            before: null,
            after: place.before,
            restore: null,
            undoable: false,
          },
        });
    }
    return prepared(addSteps(request.tableId, added, []), skipped);
  },
});

function findRow({ rows }: RemoveRequest, place: SentStep["places"][number]["place"]) {
  const row = place?.kind === "row" && rows.find(({ recordId }) => recordId === place.rowId);
  if (!row) throw new ConnectorError("invalid-request");
  return row;
}
