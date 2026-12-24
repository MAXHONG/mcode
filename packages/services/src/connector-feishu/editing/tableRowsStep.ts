import { randomUUID } from "node:crypto";
import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { rowNameOf } from "#src/connectors/gridRows.js";
import { fieldsOf, listOf } from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { isUnwritable, type Unwritable } from "./editValues.js";
import {
  chunks,
  prepared,
  preparedRemoval,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import {
  allRecords,
  cellsOf,
  cellSpot,
  getRecords,
  markOf,
  markOnly,
  readTable,
  rowSpot,
  summary,
  valueIn,
  type DataTable,
  type TableRecord,
} from "./tableRecords.js";
import { cellWrite, readPeople, writeBack, type CellWrite } from "./tableValues.js";
import { fieldsFor } from "./tableValuesStep.js";

type AddRows = Extract<EditChange, { action: "add-rows" }>;
type Remove = Extract<EditChange, { action: "remove" }>;

export interface AddRequest {
  table: string;
  rows: Array<{ item: number; cells: CellWrite[] }>;
  newOptions: AddRows["newOptions"];
  /** 没有回执时，只在这之后本人新建的记录里找。 */
  since: number;
  token: string;
}

export interface RemoveRequest {
  table: string;
  since: number;
  rows: Array<{ row: string; mark: string }>;
}

/** 平台一次最多新建 1000 条、删除 500 条。 */
const ROWS_PER_STEP = 200;
const COLUMN_GONE: Unwritable = { reason: "column-changed" };
/** 本机和平台的时钟差。 */
const CLOCK_SLACK_MS = 5 * 60_000;

export async function prepareRecordRows(
  target: EditTarget,
  { gridId, items, newOptions }: AddRows,
): Promise<PreparedChange> {
  const table = await readTable(target, gridId);
  const { sources, self } = await readPeople(
    target,
    items.map(({ values }) => values),
  );
  const context = { table, records: await getRecords(target, gridId, sources), self, newOptions };
  const skipped: SkippedPlace[] = [];
  const added: NewRow[] = [];
  for (const [item, { values }] of items.entries()) {
    const cells: CellWrite[] = [];
    let bad: SkippedPlace | null = null;
    for (const [columnId, value] of Object.entries(values)) {
      const column = table.columns.find(({ id }) => id === columnId);
      const write = column ? cellWrite(value, column, context) : COLUMN_GONE;
      if (isUnwritable(write)) {
        const spot = cellSpot(table, undefined, column?.name ?? null);
        bad = { item, columnId, spot, ...write };
        break;
      }
      if (write.written) cells.push(write);
    }
    if (bad) skipped.push(bad);
    else added.push({ cells, place: newPlace(table, item, cells) });
  }
  return prepared(addSteps(target, table, added, newOptions), skipped);
}

interface NewRow {
  cells: CellWrite[];
  place: EditStepPlace;
}

function newPlace(table: DataTable, item: number, cells: readonly CellWrite[]): EditStepPlace {
  const texts = table.columns.flatMap(({ id }) => {
    const shown = cells.find(({ column }) => column === id)?.shown;
    return shown ? [shown] : [];
  });
  return {
    item,
    columnId: null,
    spot: { kind: "row", grid: table.name, row: null, name: rowNameOf(texts) },
    place: null,
    before: null,
    after: texts.join(" | "),
    restore: null,
    undoable: true,
  };
}

function addSteps(
  { now }: EditTarget,
  table: DataTable,
  added: readonly NewRow[],
  newOptions: AddRows["newOptions"],
) {
  return chunks(added, ROWS_PER_STEP).map((part) => {
    const request: AddRequest = {
      table: table.id,
      rows: part.map(({ cells, place }) => ({ item: place.item, cells })),
      newOptions,
      since: now(),
      token: randomUUID(),
    };
    return stepOf(
      "records-add",
      request,
      part.map(({ place }) => place),
    );
  });
}

export const tableAddStep: EditOperation<AddRequest> = {
  async ready(target, { table: id, rows, newOptions, token }) {
    const table = await readTable(target, id);
    return {
      ids: { table: id },
      query: { user_id_type: "open_id", client_token: token },
      body: { records: rows.map(({ cells }) => ({ fields: fieldsFor(table, cells, newOptions) })) },
    };
  },

  receiptOf(data, { rows }) {
    const ids = listOf(data.records).map((record) => tokenOf(fieldsOf(record).record_id));
    return ids.length === rows.length ? ids.join(",") : null;
  },

  async check(target, request, step) {
    const table = await readTable(target, request.table);
    const ids = step.receipt?.split(",") ?? (await findAdded(target, table, request));
    if (typeof ids === "string")
      return { places: step.places.map(() => ({ state: ids })), receipt: null };
    const records = await getRecords(target, request.table, ids, true);
    const self = await target.people.self(target.scope);
    const places = step.places.map(({ item }): EditPlaceNow => {
      const index = request.rows.findIndex((row) => row.item === item);
      const record = records.get(ids[index]!);
      if (!record) return { state: "gone" };
      const text = summary(table, record);
      const { cells } = request.rows[index]!;
      if (!holds(table, record, cells)) return { state: "different", shown: text };
      // 刚加好就有人接着填了别的格子：只记自己写的，退回时才不会连别人填的一起删。
      const isShared = record.modifiedBy !== null && record.modifiedBy !== self;
      return {
        state: "as-written",
        shown: text,
        place: { kind: "row", gridId: table.id, rowId: record.id },
        mark: isShared ? markOnly(table, record, cells) : markOf(table, record),
      };
    });
    return { places, receipt: ids.join(",") };
  },

  async undo(target, request, step) {
    const table = await readTable(target, request.table);
    const found = step.receipt?.split(",") ?? (await findAdded(target, table, request));
    const ids = typeof found === "string" ? [] : found;
    const records = await getRecords(target, table.id, ids);
    const skipped: SkippedPlace[] = [];
    const removals: Removal[] = [];
    for (const [item, place] of step.places.entries()) {
      const index = request.rows.findIndex((row) => row.item === place.item);
      const record = records.get(ids[index] ?? "");
      const untouched =
        record &&
        (place.mark === null
          ? holds(table, record, request.rows[index]!.cells)
          : markOf(table, record) === place.mark);
      if (untouched) removals.push({ item, record });
      else skipped.push(skipPlace(item, place, record ? "changed-by-others" : "gone"));
    }
    return prepared(removeRowSteps(target, table, removals), skipped);
  },
};

function holds(table: DataTable, record: TableRecord, cells: readonly CellWrite[]): boolean {
  const now = cellsOf(table, record);
  return cells.every(({ column, written }) => (now[column]?.text ?? "") === written);
}

async function ownRecords(
  target: EditTarget,
  table: DataTable,
  since: number,
): Promise<TableRecord[]> {
  const self = await target.people.self(target.scope);
  const mine: TableRecord[] = [];
  for await (const record of allRecords(target, table.id)) {
    const recent = record.createdAt !== null && record.createdAt >= since;
    if (recent && record.createdBy === self) mine.push(record);
  }
  return mine;
}

/** 本人在那之后新建的、内容一样的记录；一条也没有是没写进去，条数对不上就说不清。 */
async function findAdded(
  target: EditTarget,
  table: DataTable,
  { rows, since }: AddRequest,
): Promise<string[] | "as-before" | "unclear"> {
  const mine = await ownRecords(target, table, since - CLOCK_SLACK_MS);
  const ids: string[] = [];
  let found = 0;
  for (const { cells } of rows) {
    const same = mine.filter((record) => holds(table, record, cells));
    found += same.length;
    const next = same.find(({ id }) => !ids.includes(id));
    const wanted = rows.filter((row) => sameCells(row.cells, cells)).length;
    if (next && same.length === wanted) ids.push(next.id);
  }
  if (ids.length === rows.length) return ids;
  return found === 0 ? "as-before" : "unclear";
}

const sameCells = (left: readonly CellWrite[], right: readonly CellWrite[]) => {
  const text = (cells: readonly CellWrite[]) =>
    JSON.stringify(cells.map(({ column, written }) => [column, written]).toSorted());
  return text(left) === text(right);
};

interface Removal {
  item: number;
  record: TableRecord;
}

export async function prepareRecordRemoval(
  target: EditTarget,
  { items }: Remove,
): Promise<PreparedChange> {
  const [first] = items;
  if (first?.place.kind !== "row") throw new ConnectorError("invalid-request");
  const table = await readTable(target, first.place.gridId);
  const rowIds = items.map(({ place }) => (place.kind === "row" ? place.rowId : ""));
  const records = await getRecords(target, table.id, rowIds);
  const skipped: SkippedPlace[] = [];
  const removals: Removal[] = [];
  for (const [item, { seen }] of items.entries()) {
    const record = records.get(rowIds[item]!);
    if (record && markOf(table, record) === seen) {
      removals.push({ item, record });
      continue;
    }
    const place = { columnId: null, spot: rowSpot(table, record) };
    skipped.push(skipPlace(item, place, record ? "changed-by-others" : "gone"));
  }
  return preparedRemoval(removeRowSteps(target, table, removals), skipped, LOST_WITH_RECORD);
}

/** 加回来的是一条新的记录：记录里的评论、别的表对它的关联、创建人和修改记录都没有了。 */
const LOST_WITH_RECORD = ["comments", "references", "history"] as const;

function removeRowSteps({ now }: EditTarget, table: DataTable, removals: readonly Removal[]) {
  return chunks(removals, ROWS_PER_STEP).map((part) => {
    const request: RemoveRequest = {
      table: table.id,
      since: now(),
      rows: part.map(({ record }) => ({ row: record.id, mark: markOf(table, record) })),
    };
    return stepOf(
      "records-remove",
      request,
      part.map(({ item, record }) => removedPlace(table, item, record)),
    );
  });
}

function removedPlace(table: DataTable, item: number, record: TableRecord): EditStepPlace {
  const cells = restorable(table, record);
  return {
    item,
    columnId: null,
    spot: rowSpot(table, record),
    place: { kind: "row", gridId: table.id, rowId: record.id },
    before: summary(table, record),
    after: null,
    restore: cells ? JSON.stringify(cells) : null,
    undoable: cells !== null,
  };
}

/** 重建这一条要写的每一格；有附件、位置、群组的重建不出来，为 null。 */
function restorable(table: DataTable, record: TableRecord): CellWrite[] | null {
  const now = cellsOf(table, record);
  const cells: CellWrite[] = [];
  for (const column of table.columns) {
    const text = now[column.id]?.text;
    if (!text) continue;
    const value = writeBack(valueIn(record, column), column);
    if (value === undefined) return null;
    cells.push({ column: column.id, type: column.field.type, value, written: text, shown: "" });
  }
  return cells;
}

export const tableRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { table: id, rows }) {
    const table = await readTable(target, id);
    const records = await getRecords(
      target,
      id,
      rows.map(({ row }) => row),
    );
    for (const { row, mark } of rows) {
      const record = records.get(row);
      if (!record || markOf(table, record) !== mark) throw new ConnectorError("conflict");
    }
    return { ids: { table: id }, body: { records: rows.map(({ row }) => row) } };
  },

  async check(target, { table: id, rows }, step) {
    const table = await readTable(target, id);
    const records = await getRecords(
      target,
      id,
      rows.map(({ row }) => row),
    );
    const places = step.places.map(({ place }): EditPlaceNow => {
      const rowId = rowIdOf(place);
      const record = records.get(rowId);
      if (!record) return { state: "as-written", shown: "", place: null, mark: null };
      return markOf(table, record) === rows.find(({ row }) => row === rowId)?.mark
        ? { state: "as-before" }
        : { state: "different", shown: summary(table, record) };
    });
    return { places, receipt: step.receipt };
  },

  async undo(target, { table: id, rows, since }, step) {
    const table = await readTable(target, id);
    const records = await getRecords(
      target,
      id,
      rows.map(({ row }) => row),
    );
    // 重建的是新的编号：删掉以后已经建过一样的，就是以前退回过。
    const rebuilt = await ownRecords(target, table, since);
    const skipped: SkippedPlace[] = [];
    const added: NewRow[] = [];
    for (const [item, place] of step.places.entries()) {
      const cells = place.restore === null ? null : (JSON.parse(place.restore) as CellWrite[]);
      const again = cells ? rebuilt.findIndex((record) => holds(table, record, cells)) : -1;
      if (again >= 0) rebuilt.splice(again, 1);
      if (again >= 0 || records.has(rowIdOf(place.place)))
        skipped.push(skipPlace(item, place, "unchanged"));
      else if (!cells) skipped.push(skipPlace(item, place, "not-undoable"));
      else {
        const { spot, before } = place;
        const created = { ...newPlace(table, item, []), spot, after: before, undoable: false };
        added.push({ cells, place: created });
      }
    }
    return prepared(addSteps(target, table, added, []), skipped);
  },
};

function rowIdOf(place: EditStepPlace["place"]): string {
  if (place?.kind !== "row") throw new ConnectorError("invalid-request");
  return place.rowId;
}
