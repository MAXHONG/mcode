import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  EditValue,
  PreparedChange,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { gridRowRules } from "#src/connectors/gridRows.js";
import { isUnwritable, type Unwritable } from "./editValues.js";
import {
  chunks,
  prepared,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import {
  cellsOf,
  cellSpot,
  getRecords,
  markOf,
  markOnly,
  readTable,
  shownIn,
  valueIn,
  type DataTable,
  type TableColumn,
  type TableRecord,
} from "./tableRecords.js";
import {
  cellWrite,
  optionsFor,
  readPeople,
  writeBack,
  type CellWrite,
  type ValueContext,
} from "./tableValues.js";

type SetValues = Extract<EditChange, { action: "set-values" }>;

interface RowWrite {
  row: string;
  /** 原来那几格的摘要；其他格子变了不要紧。 */
  mark: string;
  cells: CellWrite[];
}

interface ValuesRequest {
  table: string;
  rows: RowWrite[];
  /** 用户同意新增的选项；别的选项在写之前被删掉时不能写，平台会自己再建一个。 */
  newOptions: SetValues["newOptions"];
}

/** 平台一次收 1000 条；有一条不是原样整步都不发，所以分得小一些。 */
const ROWS_PER_STEP = 200;

export async function prepareRecordValues(
  target: EditTarget,
  { gridId, items, newOptions }: SetValues,
): Promise<PreparedChange> {
  const table = await readTable(target, gridId);
  const { sources, self } = await readPeople(
    target,
    items.map(({ values }) => values),
  );
  const records = await getRecords(target, gridId, [
    ...items.map(({ rowId }) => rowId),
    ...sources,
  ]);
  const context = { table, records, self, newOptions };
  const skipped: SkippedPlace[] = [];
  const planned = new Map<string, PlannedRow>();
  for (const [item, { rowId, seen, values }] of items.entries()) {
    const record = records.get(rowId);
    for (const [columnId, value] of Object.entries(values)) {
      const column = table.columns.find(({ id }) => id === columnId);
      const place = { columnId, spot: cellSpot(table, record, column?.name ?? null) };
      const write = planCell(record, column, seen, value, context);
      if (isUnwritable(write)) {
        const { reason, expects } = write;
        const skip = skipPlace(item, place, reason);
        skipped.push(expects ? { ...skip, expects } : skip);
        continue;
      }
      const row = planned.get(rowId) ?? { record: record!, cells: [], places: [] };
      planned.set(rowId, row);
      row.cells.push(write);
      row.places.push(placeFor(table, record!, column!, write, { item, ...place }));
    }
  }
  return prepared(valueSteps(table, [...planned.values()], newOptions), skipped);
}

function planCell(
  record: TableRecord | undefined,
  column: TableColumn | undefined,
  seen: string,
  value: EditValue,
  context: ValueContext,
): CellWrite | Unwritable {
  if (!column) return { reason: "column-changed" };
  if (!record) return { reason: "gone" };
  const write = cellWrite(value, column, context);
  if (isUnwritable(write)) return write;
  const now = cellsOf(context.table, record);
  if (now[column.id]!.text === write.written) return { reason: "unchanged" };
  return gridRowRules.sameCell(seen, column.id, now) ? write : { reason: "changed-by-others" };
}

interface PlannedRow {
  record: TableRecord;
  cells: CellWrite[];
  places: EditStepPlace[];
}

function placeFor(
  table: DataTable,
  record: TableRecord,
  column: TableColumn,
  write: CellWrite,
  origin: Pick<EditStepPlace, "item" | "columnId" | "spot">,
): EditStepPlace {
  const original = writeBack(valueIn(record, column), column);
  const cell = cellsOf(table, record)[column.id]!;
  const restore: CellWrite = {
    column: column.id,
    type: column.field.type,
    value: original,
    written: cell.text,
    shown: shownIn(table, record, column),
  };
  return {
    ...origin,
    place: { kind: "cell", gridId: table.id, rowId: record.id, columnId: column.id },
    before: restore.shown,
    after: write.shown,
    restore: original === undefined ? null : JSON.stringify(restore),
    undoable: original !== undefined,
  };
}

function valueSteps(
  table: DataTable,
  rows: readonly PlannedRow[],
  newOptions: SetValues["newOptions"],
): EditStep[] {
  return chunks(rows, ROWS_PER_STEP).map((part) => {
    const request: ValuesRequest = {
      table: table.id,
      rows: part.map(({ record, cells }) => ({
        row: record.id,
        mark: markOnly(table, record, cells),
        cells,
      })),
      newOptions,
    };
    return stepOf(
      "records-set",
      request,
      part.flatMap(({ places }) => places),
    );
  });
}

export const tableValuesStep: EditOperation<ValuesRequest> = {
  async ready(target, { table: id, rows, newOptions }) {
    const table = await readTable(target, id);
    const records = await readRows(target, id, rows);
    return {
      ids: { table: id },
      query: { user_id_type: "open_id" },
      body: {
        records: rows.map(({ row, mark, cells }) => {
          const record = records.get(row);
          if (!record || markOnly(table, record, cells) !== mark)
            throw new ConnectorError("conflict");
          return { record_id: row, fields: fieldsFor(table, cells, newOptions) };
        }),
      },
    };
  },

  async check(target, { table: id, rows }, step) {
    const table = await readTable(target, id);
    const records = await readRows(target, id, rows);
    const places = step.places.map(({ place }): EditPlaceNow => {
      const { row, column, write, mark } = cellAt(rows, place);
      const record = records.get(row);
      if (!record) return { state: "gone" };
      const now = cellsOf(table, record);
      const current = table.columns.find((one) => one.id === column);
      if (!current) return { state: "gone" };
      const shown = shownIn(table, record, current);
      if (now[column]!.text === write.written)
        return { state: "as-written", shown, place: null, mark: markOf(table, record) };
      return gridRowRules.sameCell(mark, column, now)
        ? { state: "as-before" }
        : { state: "different", shown };
    });
    return { places, receipt: step.receipt };
  },

  async undo(target, { table: id, rows }, step) {
    const table = await readTable(target, id);
    const records = await readRows(target, id, rows);
    const skipped: SkippedPlace[] = [];
    const planned = new Map<string, PlannedRow>();
    for (const [item, place] of step.places.entries()) {
      const { row, column, write } = cellAt(rows, place.place);
      const record = records.get(row);
      const current = table.columns.find((one) => one.id === column);
      const restore = planRestore(table, record, current, write, place.restore);
      if (isUnwritable(restore)) {
        skipped.push(skipPlace(item, place, restore.reason));
        continue;
      }
      const plan = planned.get(row) ?? { record: record!, cells: [], places: [] };
      planned.set(row, plan);
      plan.cells.push(restore);
      plan.places.push({
        item,
        columnId: place.columnId,
        spot: place.spot,
        place: place.place,
        before: shownIn(table, record!, current!),
        after: place.before,
        restore: null,
        undoable: false,
      });
    }
    return prepared(valueSteps(table, [...planned.values()], []), skipped);
  },
};

function planRestore(
  table: DataTable,
  record: TableRecord | undefined,
  column: TableColumn | undefined,
  write: CellWrite,
  saved: string | null,
): CellWrite | Unwritable {
  if (!record) return { reason: "gone" };
  if (!column) return { reason: "column-changed" };
  if (saved === null) return { reason: "not-undoable" };
  const restore = JSON.parse(saved) as CellWrite;
  const now = cellsOf(table, record)[column.id]!.text;
  if (now === restore.written) return { reason: "unchanged" };
  if (now !== write.written) return { reason: "changed-by-others" };
  return hasOptions(column, restore) ? restore : { reason: "option-missing" };
}

const readRows = (target: EditTarget, table: string, rows: readonly RowWrite[]) =>
  getRecords(
    target,
    table,
    rows.map(({ row }) => row),
  );

/** 平台按列名写；选项不在了的不能写，否则平台会自己新建一个。 */
export function fieldsFor(
  { columns }: DataTable,
  cells: readonly CellWrite[],
  newOptions: SetValues["newOptions"],
): Record<string, unknown> {
  return Object.fromEntries(
    cells.map((cell) => {
      const column = columns.find(({ id }) => id === cell.column);
      if (column?.field.type !== cell.type || !hasOptions(column, cell, newOptions))
        throw new ConnectorError("conflict");
      return [column.name, cell.value];
    }),
  );
}

function hasOptions(
  column: TableColumn,
  { value }: CellWrite,
  newOptions: SetValues["newOptions"] = [],
): boolean {
  if (column.type !== "option" && column.type !== "options") return true;
  const allowed = optionsFor(column, newOptions);
  return [value ?? []].flat().every((name) => allowed.has(String(name)));
}

function cellAt(rows: readonly RowWrite[], place: EditStepPlace["place"]) {
  if (place?.kind !== "cell") throw new ConnectorError("invalid-request");
  const { rowId: row, columnId: column } = place;
  const found = rows.find((one) => one.row === row);
  const write = found?.cells.find((cell) => cell.column === column);
  if (!found || !write) throw new ConnectorError("invalid-request");
  return { row, column, write, mark: found.mark };
}
