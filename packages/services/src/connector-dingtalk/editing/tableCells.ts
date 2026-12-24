import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import { gridRowRules, type GridCells } from "../../connectors/gridRows.js";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  EditValue,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { chunk, prepared, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import {
  cellsOf,
  type DataTable,
  fieldSpot,
  getRecords,
  isRounded,
  markOf,
  readDataTable,
  readFields,
  RECORDS_PER_CALL,
  shownOf,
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
  type ValueContext,
  writeBack,
} from "./tableValues.js";

/** 填 AI 表格的格子。平台写明结果不明时不许重发，所以一次也不再发。 */
export const TABLE_CELLS = "table.cells";

const requestSchema = z.object({
  tableId: z.string(),
  rows: z.array(
    z.object({
      recordId: z.string(),
      /** 要改的几格原来的样子；别的格子变了不要紧。 */
      mark: z.string(),
      cells: z.array(fieldWriteSchema),
    }),
  ),
  newOptions: z.array(z.object({ columnId: z.string(), name: z.string() })),
});
type CellsRequest = z.infer<typeof requestSchema>;

type SetValues = Extract<EditChange, { action: "set-values" }>;

export async function prepareTableValues(
  scope: EditScope,
  { gridId, items, newOptions }: SetValues,
): Promise<PreparedChange> {
  const table = await readDataTable(scope, gridId);
  const context = await readValueContext(
    scope,
    table,
    items.map(({ values }) => values),
    newOptions,
  );
  const records = await getRecords(
    scope,
    gridId,
    items.map(({ rowId }) => rowId),
  );
  const skipped: SkippedPlace[] = [];
  const planned: PlannedCell[] = [];
  for (const [item, { rowId, seen, values }] of items.entries()) {
    const record = records.get(rowId);
    for (const [columnId, value] of Object.entries(values)) {
      const field = table.fields.find(({ id }) => id === columnId);
      const spot = fieldSpot(table, record, field);
      const write = planCell(record, field, seen, value, context);
      if (isRefusal(write)) {
        const { reason, expects } = write;
        skipped.push(skip(item, spot, reason, { columnId, ...(expects ? { expects } : {}) }));
        continue;
      }
      const back = writeBack(record!.cells[columnId], field!);
      planned.push({
        record: record!,
        write,
        place: {
          item,
          columnId,
          spot,
          place: { kind: "cell", gridId, rowId, columnId },
          before: shownOf(record!.cells[columnId], field!),
          after: write.shown,
          restore: back && JSON.stringify(back),
          undoable: back !== null,
        },
      });
    }
  }
  return prepared(cellSteps(table, planned, newOptions), skipped);
}

function planCell(
  record: TableRecord | undefined,
  field: TableField | undefined,
  seen: string,
  value: EditValue,
  context: ValueContext,
): FieldWrite | Refusal {
  if (!field) return { reason: "column-changed" };
  if (!record) return { reason: "gone" };
  const write = fieldWrite(value, field, context);
  if (isRefusal(write)) return write;
  const now = cellsOf(context.fields, record);
  if (now[field.id]!.text === write.written) return { reason: "unchanged" };
  return gridRowRules.sameCell(seen, field.id, now) ? write : { reason: "changed-by-others" };
}

interface PlannedCell {
  record: TableRecord;
  write: FieldWrite;
  place: EditStepPlace;
}

function cellSteps(
  { id: tableId, fields }: Pick<DataTable, "id" | "fields">,
  planned: readonly PlannedCell[],
  newOptions: SetValues["newOptions"],
): EditStep[] {
  const rows = [...Map.groupBy(planned, ({ record }) => record.id).values()];
  return chunk(rows, RECORDS_PER_CALL).map((group) => {
    const request: CellsRequest = {
      tableId,
      rows: group.map((cells) => {
        const { record } = cells[0]!;
        const writes = cells.map(({ write }) => write);
        return { recordId: record.id, mark: markOnly(fields, record, writes), cells: writes };
      }),
      newOptions: [...newOptions],
    };
    return {
      request: encodeRequest(TABLE_CELLS, request),
      grant: "edit",
      resend: "never",
      places: group.flat().map(({ place }) => place),
    };
  });
}

function markOnly(
  fields: readonly TableField[],
  record: TableRecord,
  cells: readonly FieldWrite[],
): string {
  const now = cellsOf(fields, record);
  return gridRowRules.mark(
    Object.fromEntries(cells.map(({ field }) => [field, now[field] ?? { text: "" }])),
  );
}

const readRows = (scope: EditScope, { tableId, rows }: CellsRequest) =>
  getRecords(
    scope,
    tableId,
    rows.map(({ recordId }) => recordId),
  );

export const tableCells = defineStep<CellsRequest>(requestSchema, {
  async apply(scope, request, send) {
    const { tableId, rows, newOptions } = request;
    const fields = await readFields(scope, tableId);
    const records = await readRows(scope, request);
    const same = rows.every(({ recordId, mark, cells }) => {
      const record = records.get(recordId);
      return (
        record !== undefined &&
        markOnly(fields, record, cells) === mark &&
        cells.every((cell) => canWrite(fields, cell, newOptions))
      );
    });
    if (!same) throw new ConnectorError("conflict");
    return toApplied(
      await send("aitable", "update_records", {
        baseId: scope.nodeId,
        tableId,
        records: rows.map(({ recordId, cells }) => ({ recordId, cells: toPayload(cells) })),
      }),
    );
  },
  async check(scope, request, { places, receipt }) {
    const fields = await readFields(scope, request.tableId);
    const records = await readRows(scope, request);
    return {
      places: places.map((place) => {
        const { row, write } = findCell(request, place);
        return cellNow(fields, records.get(row.recordId), row.mark, write);
      }),
      receipt,
    };
  },
  async undo(scope, request, step) {
    const fields = await readFields(scope, request.tableId);
    const records = await readRows(scope, request);
    const skipped: SkippedPlace[] = [];
    const planned: PlannedCell[] = [];
    for (const [item, place] of step.places.entries()) {
      const { row, write } = findCell(request, place);
      const record = records.get(row.recordId);
      const restore = planRestore(fields, record, write, place);
      if (isRefusal(restore)) skipped.push(skipPlace(item, place, restore.reason));
      else
        planned.push({
          record: record!,
          write: restore,
          place: {
            ...place,
            item,
            before: place.after,
            after: place.before,
            restore: null,
            undoable: false,
          },
        });
    }
    const table = { id: request.tableId, fields };
    return prepared(cellSteps(table, planned, []), skipped);
  },
});

export const toPayload = (cells: readonly FieldWrite[]) =>
  Object.fromEntries(cells.map(({ field, value }) => [field, value]));

function cellNow(
  fields: readonly TableField[],
  record: TableRecord | undefined,
  before: string,
  write: FieldWrite,
): EditPlaceNow {
  const field = fields.find(({ id }) => id === write.field);
  if (!record || !field) return { state: "gone" };
  const now: GridCells = cellsOf(fields, record);
  const value = record.cells[field.id];
  const shown = shownOf(value, field);
  const written = {
    state: "as-written",
    shown,
    place: null,
    mark: markOf(fields, record),
  } as const;
  if ((now[field.id]?.text ?? "") === write.written) return written;
  // 先看是不是还没有动：四舍五入以后才相同的，可能就是原来的数。
  if (gridRowRules.sameCell(before, field.id, now)) return { state: "as-before" };
  return isRounded(field, write.written, value) ? written : { state: "different", shown };
}

function planRestore(
  fields: readonly TableField[],
  record: TableRecord | undefined,
  write: FieldWrite,
  { restore: saved, mark }: Pick<SentStep["places"][number], "restore" | "mark">,
): FieldWrite | Refusal {
  const field = fields.find(({ id }) => id === write.field);
  if (!record) return { reason: "gone" };
  if (!field) return { reason: "column-changed" };
  if (saved === null) return { reason: "not-undoable" };
  const restore = fieldWriteSchema.parse(JSON.parse(saved));
  const cells = cellsOf(fields, record);
  const now = cells[field.id]?.text ?? "";
  if (now === restore.written) return { reason: "unchanged" };
  // 平台四舍五入过的，要和核对时记下的一模一样，才是写进去的那个数。
  const isKept = mark !== null && gridRowRules.sameCell(mark, field.id, cells);
  const isMine =
    now === write.written
      ? mark === null || isKept
      : isKept && isRounded(field, write.written, record.cells[field.id]);
  if (!isMine) return { reason: "changed-by-others" };
  return canWrite(fields, restore, []) ? restore : { reason: "option-missing" };
}

function findCell({ rows }: CellsRequest, { place }: Pick<EditStepPlace, "place">) {
  if (place?.kind !== "cell") throw new ConnectorError("invalid-request");
  const row = rows.find(({ recordId }) => recordId === place.rowId);
  const write = row?.cells.find(({ field }) => field === place.columnId);
  if (!row || !write) throw new ConnectorError("invalid-request");
  return { row, write };
}
