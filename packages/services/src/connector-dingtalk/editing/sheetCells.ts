import { ConnectorError, type EditSpot } from "@mcode/shared";
import { z } from "zod";
import { gridRowRules } from "../../connectors/gridRows.js";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { columnIndex, columnLetters, formatArea, type SheetArea } from "../csvPage.js";
import type { JsonObject } from "../shape.js";
import { chunk, prepared, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, type Send, toApplied } from "./scope.js";
import { readCellFacts } from "./sheetFacts.js";
import {
  cellAt,
  cellSpot,
  gridCells,
  type ColumnMap,
  hasColumns,
  isBlankCell,
  type LocatedRow,
  type LocatedRows,
  locateRows,
  markOf,
  mergeAt,
  rowNumber,
  type Sheet,
  type SheetInfo,
  type SheetRow,
  whyMissing,
} from "./sheetGrid.js";
import { dateSample } from "./sheetText.js";
import {
  type CellFacts,
  cellWrite,
  type CellWrite,
  cellWriteSchema,
  EMPTY_CELL,
  holdsFiles,
  isUnwritable,
  isWritten,
  withFormat,
  writeBack,
} from "./sheetValues.js";

/** 填在线表格的格子。写的是确定的值，再写一次结果一样。 */
export const SHEET_CELLS = "sheet.cells";

/** 平台规定一次最多这么多个子操作，多了整批都不做。 */
export const OPERATIONS_PER_STEP = 20;

const requestSchema = z.object({
  gridId: z.string(),
  /** 写的时候的列，之后列号变了还能对上。 */
  columns: z.array(z.object({ id: z.string(), name: z.string() })),
  rows: z.array(
    z.object({
      row: z.number(),
      /** 写之前整行的样子。 */
      mark: z.string(),
      /** 这一行要分几步写时，别的步骤写的列：写过之后就和 mark 里的不一样了。 */
      others: z.array(z.string()),
      cells: z.array(
        z.object({
          item: z.number(),
          /** 改动里的列编号；at 是写的时候在哪一列。 */
          columnId: z.string(),
          at: z.string(),
          write: cellWriteSchema,
        }),
      ),
    }),
  ),
});
type CellsRequest = z.infer<typeof requestSchema>;
type RowRequest = CellsRequest["rows"][number];

type SetValues = Extract<EditChange, { action: "set-values" }>;

export async function prepareSetValues(
  scope: EditScope,
  change: SetValues,
): Promise<PreparedChange> {
  const { gridId, items } = change;
  const wanted = items.map(({ rowId, seen, values }) => ({
    row: rowNumber(rowId),
    mark: seen,
    changing: Object.keys(values),
  }));
  const { sheet, map, found } = await locateRows(scope, gridId, change.columns, wanted);
  const facts = await readCellFacts(
    scope,
    gridId,
    rowsOf(found),
    items.flatMap(({ values }) => Object.keys(values).flatMap((id) => map.now(id) ?? [])),
  );
  const names = new Map(change.columns.map(({ id, name }) => [id, name]));
  const skipped: SkippedPlace[] = [];
  const planned: PlannedCell[] = [];
  for (const [item, { values, seen, rowId }] of items.entries()) {
    const located = found[item]!;
    for (const [columnId, value] of Object.entries(values)) {
      const row = located.state === "found" ? located.row : null;
      const spot = cellSpot(sheet, row ?? rowNumber(rowId), names.get(columnId));
      const column = map.now(columnId);
      const refuse = (reason: SkippedPlace["reason"], expects?: SkippedPlace["expects"]) =>
        skipped.push(skip(item, spot, reason, { columnId, ...(expects ? { expects } : {}) }));
      if (column === null) refuse("column-changed");
      else if (!row) refuse(whyMissing(sheet, rowNumber(rowId)));
      else if (!gridRowRules.sameCell(seen, columnId, gridCells(row, map)))
        refuse("changed-by-others");
      else {
        const merge = mergeAt(sheet.info, row.row, column);
        const cell = cellAt(row, column);
        const known = facts(row.row, column);
        const sample = dateSample(sheet.body, column);
        const write = cellWrite(value, known, sample);
        if (merge && (merge.top !== row.row || merge.left !== column)) refuse("merged-cell");
        else if (cell.formula && value.kind !== "formula") refuse("formula");
        else if (holdsFiles(known)) refuse("read-only");
        // 公式里的行号是照着原来那一行写的。
        else if (value.kind === "formula" && row.row !== rowNumber(rowId))
          refuse("changed-by-others");
        else if (isUnwritable(write)) refuse(write.reason, write.expects);
        else if (isWritten(write.expected, cell)) refuse("unchanged");
        else planned.push({ item, columnId, column, row, write, facts: known, spot });
      }
    }
  }
  return prepared(cellSteps(sheet, planned), skipped);
}

export const rowsOf = (found: readonly LocatedRow[]): number[] =>
  found.flatMap((one) => (one.state === "found" ? [one.row.row] : []));

/** 要写的一格。 */
interface PlannedCell {
  item: number;
  columnId: string;
  column: number;
  row: SheetRow;
  write: CellWrite;
  facts: CellFacts;
  spot: EditSpot;
  /** 退回时写的，不再给退回。 */
  final?: true;
}

function cellSteps(sheet: Sheet, planned: readonly PlannedCell[]): EditStep[] {
  const { info, columns } = sheet;
  const byRow = [...Map.groupBy(planned, ({ row }) => row).values()].toSorted(
    ([left], [right]) => left!.row.row - right!.row.row,
  );
  const lines = byRow.flatMap((cells) =>
    chunk(joinedCells(info, cells[0]!.row.row, cells), OPERATIONS_PER_STEP).map((runs) => {
      const own = runs.flat();
      return { all: cells, own, operations: runs.length };
    }),
  );
  const steps: Array<typeof lines> = [];
  let operations = OPERATIONS_PER_STEP;
  for (const line of lines) {
    operations += line.operations;
    if (operations <= OPERATIONS_PER_STEP) steps.at(-1)!.push(line);
    else {
      steps.push([line]);
      ({ operations } = line);
    }
  }
  return steps.map((group) => {
    const request: CellsRequest = {
      gridId: info.id,
      columns,
      rows: group.map(({ all, own }) => ({
        row: own[0]!.row.row,
        mark: markOf(own[0]!.row),
        others: all
          .filter((cell) => !own.includes(cell))
          .map(({ column }) => columnLetters(column)),
        cells: own.map(({ item, columnId, column, write }) => ({
          item,
          columnId,
          at: columnLetters(column),
          write,
        })),
      })),
    };
    return {
      request: encodeRequest(SHEET_CELLS, request),
      grant: "edit",
      resend: "same-result",
      places: group.flatMap(({ own }) => own.map((cell) => toPlace(info.id, cell))),
    };
  });
}

const restoreSchema = z.object({ write: cellWriteSchema, format: z.string().nullable() });

function toPlace(
  gridId: string,
  { item, columnId, column, row, write, facts, spot, final }: PlannedCell,
): EditStep["places"][number] {
  const cell = cellAt(row, column);
  const back = isBlankCell(cell) && !facts.checkbox ? EMPTY_CELL : writeBack(cell, facts);
  const restore: z.infer<typeof restoreSchema> | null =
    final || !back ? null : { write: back, format: facts.format };
  return {
    item,
    columnId,
    spot,
    place: { kind: "cell", gridId, rowId: String(row.row), columnId: columnLetters(column) },
    before: cell.shown,
    after: write.expected.text,
    restore: restore && JSON.stringify(restore),
    undoable: restore !== null,
  };
}

const isMoved = (
  { row: then }: RowRequest,
  { at }: RowRequest["cells"][number],
  { row }: SheetRow,
  column: number,
) => row !== then || column !== columnIndex(at);

const readRestore = (restore: string) => restoreSchema.parse(JSON.parse(restore));
const holdsFormula = (restore: string) => readRestore(restore).write.expected.how === "formula";

/** 编号会指定成文字格式，平台也可能给日期换上格式；格式变了的要一起写回去，不然 5 会显示成 1900 年。 */
function restoreOf(restore: string, { format: now }: CellFacts): CellWrite {
  const { write, format } = readRestore(restore);
  return format === now ? write : withFormat(write, format ?? "General");
}

export const sheetCells = defineStep<CellsRequest>(requestSchema, {
  async apply(scope, request, send) {
    const { sheet, found } = await locateRows(
      scope,
      request.gridId,
      request.columns,
      request.rows.map(({ row, mark, others }) => ({ row, mark, changing: others })),
    );
    // 行号变了也要重新做计划：核对和退回都要知道写到了哪一行。认行时不看公式，所以要写的几格再单独比。
    const same = found.every((one, index) => {
      if (one.state !== "found" || one.moved) return false;
      const { mark, cells } = request.rows[index]!;
      const now = gridCells(one.row);
      return cells.every(({ at }) => gridRowRules.sameCell(mark, at, now));
    });
    const operations = request.rows.flatMap((row) => operationsOf(sheet.info, row));
    // 出计划之后又有人合并了单元格，一步可能装不下了。
    if (!same || !hasColumns(sheet, request.columns) || operations.length > OPERATIONS_PER_STEP)
      throw new ConnectorError("conflict");
    return toApplied(await sendCells(scope, send, operations));
  },
  async check(scope, request, { receipt }) {
    const located = await locateRows(
      scope,
      request.gridId,
      request.columns,
      request.rows.map(changingRow),
    );
    const cells = request.rows.flatMap((row, index) =>
      row.cells.map((cell) => cellNow(located, request.gridId, row, cell, located.found[index]!)),
    );
    // 写进去之后才有人插行的话，挪动过的每一处都有写的内容；有一处没有，就是写的时候位置已经变了，
    // 其他几处可能是碰巧一样。
    const astray = cells.some(({ now, moved }) => moved && now.state === "unclear");
    const places = cells.map(
      ({ now, moved }): EditPlaceNow => (astray && moved ? { state: "unclear" } : now),
    );
    return { places, receipt };
  },
  async undo(scope, request, step) {
    const cells = step.places.map((place) => findCell(request, place));
    const { sheet, map, found } = await locateRows(
      scope,
      request.gridId,
      request.columns,
      cells.map(({ row }, index) => ({
        ...changingRow(row),
        mark: step.places[index]!.mark ?? row.mark,
      })),
    );
    const targets = found.map((one, index) => ({ one, column: map.now(cells[index]!.cell.at) }));
    const facts = await readCellFacts(
      scope,
      request.gridId,
      rowsOf(found),
      targets.flatMap(({ column }) => column ?? []),
    );
    const skipped: SkippedPlace[] = [];
    const planned: PlannedCell[] = [];
    for (const [item, place] of step.places.entries()) {
      const { row, cell } = cells[item]!;
      const { one, column } = targets[item]!;
      if (place.restore === null) skipped.push(skipPlace(item, place, "not-undoable"));
      else if (column === null) skipped.push(skipPlace(item, place, "column-changed"));
      else if (one.state !== "found")
        skipped.push(skipPlace(item, place, whyMissing(sheet, row.row)));
      // 原来的公式里写着行号和列号，换了位置再填回去就会算到别的格子上。
      else if (isMoved(row, cell, one.row, column) && holdsFormula(place.restore))
        skipped.push(skipPlace(item, place, "not-undoable"));
      else if (!isMine(place.mark, cell, one.row, column, map)) {
        const same = gridRowRules.sameCell(row.mark, cell.at, gridCells(one.row, map));
        skipped.push(skipPlace(item, place, same ? "unchanged" : "changed-by-others"));
      } else {
        const known = facts(one.row.row, column);
        planned.push({
          item,
          columnId: place.columnId!,
          column,
          row: one.row,
          write: restoreOf(place.restore, known),
          facts: known,
          spot: place.spot,
          final: true,
        });
      }
    }
    return prepared(cellSteps(sheet, planned), skipped);
  },
});

const changingRow = ({ row, mark, others, cells }: RowRequest) => ({
  row,
  mark,
  changing: [...others, ...cells.map(({ at }) => at)],
});

/** 还是写进去的内容，之后没有人动过；核对时记下了样子的，要和那时一模一样。 */
function isMine(
  mark: string | null,
  { at, write }: RowRequest["cells"][number],
  row: SheetRow,
  column: number,
  map: ColumnMap,
): boolean {
  if (!isWritten(write.expected, cellAt(row, column))) return false;
  return mark === null || gridRowRules.sameCell(mark, at, gridCells(row, map));
}

function findCell(request: CellsRequest, place: SentStep["places"][number]) {
  // 退回可以只退其中几处，所以按改动里的编号找，不按顺序。
  for (const row of request.rows) {
    const cell = row.cells.find(
      ({ item, columnId }) => item === place.item && columnId === place.columnId,
    );
    if (cell) return { row, cell };
  }
  throw new ConnectorError("invalid-request");
}

/** 一行里哪几格能写成一个子操作：范围碰到合并单元格时平台会拒绝，要分开写。 */
function joinedCells<T extends { column: number }>(
  { merges }: SheetInfo,
  row: number,
  cells: readonly T[],
): T[][] {
  const runs: T[][] = [];
  for (const cell of cells.toSorted((left, right) => left.column - right.column)) {
    const from = runs.at(-1)?.[0]!.column;
    const crosses = merges.some(
      ({ top, bottom, left, right }) =>
        row >= top && row <= bottom && left <= cell.column && right >= (from ?? 0),
    );
    if (from === undefined || crosses) runs.push([cell]);
    else runs.at(-1)!.push(cell);
  }
  return runs;
}

const operationsOf = (info: SheetInfo, { row, cells }: RowRequest): JsonObject[] =>
  rowOperations(
    info,
    row,
    cells.map(({ at, write }) => ({ column: columnIndex(at), cell: write.cell })),
  );

/** 写一行里的几格。 */
export function rowOperations(
  info: SheetInfo,
  row: number,
  cells: ReadonlyArray<{ column: number; cell: JsonObject }>,
): JsonObject[] {
  return joinedCells(info, row, cells).map((run) => {
    const area = { top: row, bottom: row, left: run[0]!.column, right: run.at(-1)!.column };
    const values = new Map(run.map(({ column, cell }) => [column, cell]));
    return setCells(info.id, area, [
      Array.from(
        { length: area.right - area.left + 1 },
        (_, offset) =>
          // 空对象表示这一格保留原样。
          values.get(area.left + offset) ?? {},
      ),
    ]);
  });
}

export const setCells = (sheetId: string, area: SheetArea, cells: JsonObject[][]): JsonObject => ({
  toolName: "set_cell_range",
  input: { sheetId, rangeAddress: formatArea(area), cells },
});

/** 官方命令行也把子操作编码成文字再发：直接给对象，平台可能把里面的真假值改成文字。 */
export const sendCells = (scope: EditScope, send: Send, operations: readonly JsonObject[]) =>
  send("sheet", "batch_update", {
    nodeId: scope.nodeId,
    operationsJson: JSON.stringify(operations),
    continueOnError: false,
  });

function cellNow(
  { sheet, map }: LocatedRows,
  gridId: string,
  { row, mark }: RowRequest,
  { at, write }: RowRequest["cells"][number],
  located: LocatedRow,
): { now: EditPlaceNow; moved: boolean } {
  if (located.state !== "found") {
    // 那个行号上还有内容，只是认不出是不是同一行。写的内容在那里时，也可能是写到了别的行。
    const there = sheet.body.find((one) => one.row === row);
    const landed = there && isWritten(write.expected, cellAt(there, columnIndex(at)));
    return { now: { state: there ? "unclear" : "gone" }, moved: landed ?? false };
  }
  const column = map.now(at);
  if (column === null) return { now: { state: "unclear" }, moved: false };
  const moved = located.moved || column !== columnIndex(at);
  const cell = cellAt(located.row, column);
  const cells = gridCells(located.row, map);
  if (isWritten(write.expected, cell)) {
    const place = { kind: "cell", gridId, rowId: String(located.row.row), columnId: at } as const;
    const now = {
      state: "as-written",
      shown: cell.shown,
      place: located.moved ? place : null,
      mark: gridRowRules.mark(cells),
    } as const;
    return { now, moved };
  }
  if (moved) return { now: { state: "unclear" }, moved };
  const same = gridRowRules.sameCell(mark, at, cells);
  return { now: same ? { state: "as-before" } : { state: "different", shown: cell.shown }, moved };
}
