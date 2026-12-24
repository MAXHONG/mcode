import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  EditValue,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { gridRowRules } from "#src/connectors/gridRows.js";
import { fieldsOf, listOf } from "../payload.js";
import { columnName } from "../spreadsheet.js";
import { isUnwritable, type Unwritable } from "./editValues.js";
import { prepared, skipPlace, stepOf, type EditOperation, type EditTarget } from "./operation.js";
import { formatStep, type WrittenRow } from "./sheetFormatStep.js";
import {
  gridCells,
  locateRows,
  markOf,
  readSheetInfo,
  readSheetInfos,
  sheetIn,
  whyMissing,
  type ColumnMap,
  type LocatedRow,
  type LocatedRows,
  type SheetInfo,
  type SheetRow,
  type ThenColumn,
} from "./sheetGrid.js";
import {
  cellSpot,
  firstRowOf,
  lookAgain,
  peopleIn,
  rowNumber,
  rowNumberOf,
  rowSteps,
  sentAt,
} from "./sheetPlaces.js";
import { coveredCells, lockedCells, readDropdowns, type DropdownAt } from "./sheetRules.js";
import {
  cellWrite,
  isWritten,
  restoreOf,
  type CellWrite,
  type SentCell,
  type SheetValueContext,
} from "./sheetValues.js";

type SetValues = Extract<EditChange, { action: "set-values" }>;

interface RowWrite {
  /** 准备时的行号，只当线索。 */
  row: number;
  /** 准备时整行的摘要。 */
  mark: string;
  cells: SentCell[];
}

interface CellsRequest {
  grid: string;
  columns: readonly ThenColumn[];
  rows: RowWrite[];
}

interface PlannedRow {
  row: SheetRow;
  mark: string;
  cells: SentCell[];
  places: EditStepPlace[];
}

export async function prepareSheetValues(
  target: EditTarget,
  { gridId, columns, items }: SetValues,
): Promise<PreparedChange> {
  const { owner, sheets } = await readSheetInfos(target);
  const info = sheetIn(sheets, gridId);
  const { sources, self } = await peopleIn(
    target,
    items.map(({ values }) => values),
  );
  const wanted = items.map(({ rowId, seen, values }) => ({
    row: rowNumber(rowId),
    mark: seen,
    changing: Object.keys(values),
  }));
  const sheet = await locateRows(target, info, columns, [
    ...wanted,
    ...sources.map((source) => ({ ...source, changing: [] })),
  ]);
  const covered = coveredCells(info);
  const locked = await lockedCells(target, info, owner);
  const dropdownAt = await readDropdowns(
    target,
    info,
    sheet.found.flatMap((one) => (one.state === "found" ? [one.row.row] : [])),
  );
  const context: SheetValueContext = {
    self,
    personAt(row, seen, column) {
      const at = sources.findIndex((one) => String(one.row) === row && one.mark === seen);
      const found = sheet.found[items.length + at];
      const index = sheet.map.now(column)?.index;
      if (found?.state !== "found" || index === undefined) return null;
      return found.row.cells[index] ?? null;
    },
  };

  const plan = (item: number, columnId: string, value: EditValue): CellWrite | Unwritable => {
    const column = sheet.map.now(columnId);
    if (!column) return { reason: "column-changed" };
    const found = sheet.found[item]!;
    if (found.state !== "found")
      return { reason: whyMissing(sheet.rows, rowNumber(items[item]!.rowId)) };
    const { row, moved } = found;
    if (covered(row.row, column.index)) return { reason: "merged-cell" };
    if (locked(row.row, column.index)) return { reason: "locked" };
    const now = row.cells[column.index];
    const dropdown = dropdownAt(row.row, column.index);
    const write = cellWrite(value, columnId, now, dropdown, context);
    if (isUnwritable(write)) return write;
    if (isWritten(write, now) && !write.format) return { reason: "unchanged" };
    if (now?.formula && value.kind !== "formula") return { reason: "formula" };
    // 公式里写的是当时的行号，行挪动过就对不上了。
    if (moved && value.kind === "formula") return { reason: "changed-by-others" };
    const same = gridRowRules.sameCell(items[item]!.seen, columnId, gridCells(row, sheet.map));
    return same ? write : { reason: "changed-by-others" };
  };

  const skipped: SkippedPlace[] = [];
  const planned = new Map<number, PlannedRow>();
  for (const [item, { values }] of items.entries()) {
    const found = sheet.found[item]!;
    for (const [columnId, value] of Object.entries(values)) {
      const name = sheet.map.now(columnId)?.name ?? columns.find(({ id }) => id === columnId)?.name;
      const at = found.state === "found" ? found.row : wanted[item]!.row;
      const origin = { item, columnId, spot: cellSpot(sheet, at, name ?? "") };
      const write = plan(item, columnId, value);
      if (isUnwritable(write)) {
        const { reason, expects } = write;
        const skip = skipPlace(item, origin, reason);
        skipped.push(expects ? { ...skip, expects } : skip);
      } else if (found.state === "found") {
        addTo(planned, sheet, found.row, write, {
          ...origin,
          ...placeOf(info, sheet, found, write, dropdownAt),
        });
      }
    }
  }
  return prepared(cellSteps(info, columns, [...planned.values()], sheet), skipped);
}

function addTo(
  planned: Map<number, PlannedRow>,
  { map }: LocatedRows,
  row: SheetRow,
  write: CellWrite,
  place: EditStepPlace,
): void {
  const plan = planned.get(row.row) ?? { row, mark: markOf(row, map), cells: [], places: [] };
  planned.set(row.row, plan);
  plan.cells.push({ ...write, item: place.item });
  plan.places.push(place);
}

function placeOf(
  info: SheetInfo,
  { map }: LocatedRows,
  { row }: Extract<LocatedRow, { state: "found" }>,
  { column, shown, format, numeric }: CellWrite,
  dropdownAt: DropdownAt,
): Omit<EditStepPlace, "item" | "columnId" | "spot"> {
  const { index } = map.now(column)!;
  const cell = row.cells[index];
  const original = restoreOf(column, cell, dropdownAt(row.row, index));
  const restore = original && numeric ? { ...original, numeric: false } : original;
  // 原来的数字格式读不出来，改成日期格式以后就换不回去。
  const undoable = restore !== null && !(format && typeof cell?.value === "number");
  return {
    place: { kind: "cell", gridId: info.id, rowId: String(row.row), columnId: column },
    before: cell?.shown ?? "",
    after: shown,
    restore: undoable ? JSON.stringify(restore) : null,
    undoable,
  };
}

/** 要设日期格式的行单独成步，后面跟一步设格式。 */
function cellSteps(
  { id: grid }: SheetInfo,
  columns: readonly ThenColumn[],
  rows: readonly PlannedRow[],
  { map }: LocatedRows,
): EditStep[] {
  const isPlain = ({ cells }: PlannedRow) => cells.every(({ format }) => !format);
  const [plain, formatted] = [rows.filter(isPlain), rows.filter((row) => !isPlain(row))];
  return [...rowSteps(plain), ...rowSteps(formatted)].flatMap((part) => {
    const places = part.flatMap((row) => row.places);
    const request: CellsRequest = {
      grid,
      columns,
      rows: part.map(({ row, mark, cells }) => ({ row: row.row, mark, cells })),
    };
    const write = stepOf("cells-set", request, places);
    const written = part.map((row) => afterWriting(row, map));
    const format = formatStep({ grid, columns, rows: written }, places);
    return format ? [write, { ...format, followsPrevious: true }] : [write];
  });
}

/** 写完之后这一行应该是什么样，设格式之前用它找到同一行。 */
function afterWriting({ row, cells }: PlannedRow, map: ColumnMap): WrittenRow {
  const written = cells.map(({ column, written: text, compare }) => {
    const formula = compare === "formula" ? { formula: true as const } : {};
    return [column, { text, ...formula }] as const;
  });
  const mark = gridRowRules.mark({ ...gridCells(row, map), ...Object.fromEntries(written) });
  return { row: row.row, mark, cells };
}

function locate(target: EditTarget, info: SheetInfo, { columns, rows }: CellsRequest) {
  const wanted = rows.map(({ row, mark, cells }) => ({
    row,
    mark,
    changing: cells.map(({ column }) => column),
  }));
  return locateRows(target, info, columns, wanted);
}

export const sheetCellsStep: EditOperation<CellsRequest> = {
  async ready(target, request) {
    const info = await readSheetInfo(target, request.grid);
    const { map, found } = await locate(target, info, request);
    const valueRanges = request.rows.flatMap(({ mark, cells }, index) => {
      const at = found[index]!;
      if (at.state !== "found") throw new ConnectorError("conflict");
      const now = gridCells(at.row, map);
      const writes = cells.map(({ column, value, compare }) => {
        const place = map.now(column);
        const same = place && gridRowRules.sameCell(mark, column, now);
        if (!same || (compare === "formula" && at.moved)) throw new ConnectorError("conflict");
        return { index: place.index, value };
      });
      const { row } = at.row;
      return runsOf(writes).map(({ from, values }) => {
        const [first, last] = [columnName(from + 1), columnName(from + values.length)];
        return { range: `${info.id}!${first}${row}:${last}${row}`, values: [values] };
      });
    });
    return { body: { valueRanges } };
  },

  /** 实际写到了哪几行：准备之后可能有人在上面插过行。 */
  receiptOf(data, { rows }) {
    const numbers = listOf(data.responses).map((item) => firstRowOf(fieldsOf(item).updatedRange));
    const written = numbers.filter((row, index) => row !== numbers[index - 1]);
    return written.length === rows.length ? written.join(",") : null;
  },

  async check(target, request, step) {
    const places = await lookAgain(
      target,
      request.rows.flatMap(({ cells }) => cells),
      () => checkCells(target, request, step),
      (found) => found.some(({ state }) => state === "as-before"),
    );
    return { places, receipt: step.receipt };
  },

  async undo(target, request, step) {
    const info = await readSheetInfo(target, request.grid);
    const sent = step.places.map((place) => sentAt(request.rows, place));
    const sheet = await locateRows(
      target,
      info,
      request.columns,
      step.places.map(({ place, mark }, index) => ({
        row: rowNumberOf(place),
        mark: mark ?? sent[index]!.row.mark,
        // 同一行里一起写的几格也不看：可以只退回其中一格。
        changing: sent[index]!.row.cells.map(({ column }) => column),
      })),
    );
    const skipped: SkippedPlace[] = [];
    const planned = new Map<number, PlannedRow>();
    for (const [item, place] of step.places.entries()) {
      const { row, writes } = sent[item]!;
      const [write] = writes;
      const found = sheet.found[item]!;
      const moved = found.state === "found" && found.row.row !== row.row;
      const restore = planRestore(sheet, found, write, place, moved);
      if (isUnwritable(restore)) skipped.push(skipPlace(item, place, restore.reason));
      else if (found.state === "found") {
        const now = found.row.cells[sheet.map.now(write.column)!.index];
        addTo(planned, sheet, found.row, restore, {
          item,
          columnId: place.columnId,
          spot: place.spot,
          place: {
            kind: "cell",
            gridId: info.id,
            rowId: String(found.row.row),
            columnId: write.column,
          },
          before: now?.shown ?? "",
          after: place.before,
          restore: null,
          undoable: false,
        });
      }
    }
    return prepared(cellSteps(info, request.columns, [...planned.values()], sheet), skipped);
  },
};

async function checkCells(
  target: EditTarget,
  request: CellsRequest,
  { places, receipt }: SentStep,
): Promise<EditPlaceNow[]> {
  const info = await readSheetInfo(target, request.grid);
  const sheet = await locate(target, info, request);
  const numbers = receipt?.split(",").map(Number);
  const found = places.map((place) => {
    const { row, writes, index } = sentAt(request.rows, place);
    const [write] = writes;
    const sentTo = numbers?.[index] ?? row.row;
    return cellNow(sheet, sheet.found[index]!, row, write, sentTo, place);
  });
  // 有一行挪动过又没有写上，或者写的内容落在认不出的一行上，说明这一步可能写错了行：挪动过的都说不准。
  const astray = found.some(({ now, moved }) => moved && now.state === "unclear");
  return found.map(({ now, moved }) => (astray && moved ? { state: "unclear" } : now));
}

function cellNow(
  { map, rows }: LocatedRows,
  found: LocatedRow,
  { mark }: RowWrite,
  write: SentCell,
  sentTo: number,
  { place }: EditStepPlace,
): { now: EditPlaceNow; moved: boolean } {
  const column = map.now(write.column);
  if (!column) return { now: { state: "gone" }, moved: false };
  if (found.state !== "found") {
    const there = rows.find(({ row }) => row === sentTo)?.cells[column.index];
    // 认不出是哪一行，可是写进去的内容在当时的行号上：可能写到了别的行。
    const landed = write.written !== "" && isWritten(write, there);
    return { now: { state: landed ? "unclear" : "gone" }, moved: landed };
  }
  const { row } = found;
  const moved = row.row !== sentTo;
  const cell = row.cells[column.index];
  const shown = cell?.shown ?? "";
  if (isWritten(write, cell)) {
    const rowId = String(row.row);
    const elsewhere = place?.kind === "cell" && place.rowId !== rowId ? { ...place, rowId } : null;
    const now = { state: "as-written", shown, place: elsewhere, mark: markOf(row, map) } as const;
    return { now, moved };
  }
  if (moved) return { now: { state: "unclear" }, moved };
  const same = gridRowRules.sameCell(mark, write.column, gridCells(row, map));
  return { now: same ? { state: "as-before" } : { state: "different", shown }, moved };
}

function planRestore(
  { map, rows }: LocatedRows,
  found: LocatedRow,
  write: CellWrite,
  { place, restore: saved, mark }: SentStep["places"][number],
  moved: boolean,
): CellWrite | Unwritable {
  const column = map.now(write.column);
  if (!column) return { reason: "column-changed" };
  if (found.state !== "found") return { reason: whyMissing(rows, rowNumberOf(place)) };
  if (saved === null) return { reason: "not-undoable" };
  const restore = JSON.parse(saved) as CellWrite;
  const now = found.row.cells[column.index];
  if (isWritten(restore, now)) return { reason: "unchanged" };
  // 公式不分大小写、多选不分先后，核对时宽一些没有关系；退回要和核对那一刻存的一模一样，不然会盖掉别人的。
  const untouched =
    isWritten(write, now) &&
    (mark === null || gridRowRules.sameCell(mark, write.column, gridCells(found.row, map)));
  if (!untouched) return { reason: "changed-by-others" };
  return moved && restore.compare === "formula" ? { reason: "not-undoable" } : restore;
}

/** 挨着的几格合成一段。 */
function runsOf(writes: ReadonlyArray<{ index: number; value: unknown }>) {
  const runs: Array<{ from: number; values: unknown[] }> = [];
  for (const { index, value } of writes.toSorted((a, b) => a.index - b.index)) {
    const last = runs.at(-1);
    if (last && last.from + last.values.length === index) last.values.push(value);
    else runs.push({ from: index, values: [value] });
  }
  return runs;
}
