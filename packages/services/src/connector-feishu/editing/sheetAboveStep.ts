import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  PreparedChange,
} from "#src/connectors/editingData.js";
import { countsNewRows, extendRanges, gridRowRules } from "#src/connectors/gridRows.js";
import { columnName } from "../spreadsheet.js";
import {
  prepared,
  skipAll,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import { wantedRows, type WrittenRow } from "./sheetFormatStep.js";
import {
  gridCells,
  locateRows,
  markOf,
  readSheet,
  readSheetInfo,
  type SheetCell,
  type SheetRow,
  type ThenColumn,
} from "./sheetGrid.js";
import { sentAt, signatureOf, summary } from "./sheetPlaces.js";
import { insertSteps, linesOf, writtenRows, type AddRequest } from "./sheetRowPlans.js";
import { planNewRows } from "./sheetRowsStep.js";
import { lockedCells, splitsMerge } from "./sheetRules.js";
import { isWritten, type SentCell } from "./sheetValues.js";

type AddRows = Extract<EditChange, { action: "add-rows" }>;

interface TotalRequest {
  grid: string;
  columns: readonly ThenColumn[];
  /** 上一步插进去的几行。 */
  rows: WrittenRow[];
  /** 合计那一行插完之后的行号和摘要，和要扩大范围的几列。 */
  total: { row: number; mark: string; extending: string[] };
}

/**
 * 新的行插在合计上面。合计公式的范围正好到最后一行数据为止，平台不会自己把新的行算进去，所以多一步把范围
 * 扩大。
 */
export async function prepareRowsAbove(
  target: EditTarget,
  change: AddRows,
  above: NonNullable<AddRows["above"]>,
): Promise<PreparedChange> {
  const sheet = await readSheet(target, change.gridId, change.columns);
  const { info, body, first, map } = sheet;
  const lines = linesOf(sheet);
  const found = gridRowRules.locate(lines, above.rowId, above.seen, new Set(map.lost));
  if (found.state !== "found") throw new ConnectorError("conflict");
  const total = body[found.index]!;
  // 合计上面空着一行的，那一行留在合计上面，新的行接着数据，范围才接得上。
  const previous = body[found.index - 1];
  const last = previous?.row ?? first - 1;
  const { added, skipped } = await planNewRows(target, sheet, change, last);
  if (splitsMerge(info, last + 1)) {
    const covered = added.map(({ place }) => skipPlace(place.item, place, "merged-cell"));
    return prepared([], [...skipped, ...covered]);
  }

  const locked = await lockedCells(target, info, sheet.owner);
  const canWrite = (column: number) => !locked(total.row, column);
  const extending = total.cells.flatMap((cell, column) => {
    const id = map.past(column);
    return id && isShort(cell, last) && canWrite(column) ? [id] : [];
  });
  const gap = {
    row: last + 1,
    above: previous ? signatureOf(gridCells(previous, map)) : null,
    below: signatureOf(gridCells(total, map)),
  };
  const mark = markOf(total, map);
  const steps = insertSteps(sheet, added, gap, (request, places, next) => {
    const row = total.row + next - gap.row;
    return extendStep(request, places, { row, mark, extending });
  });
  const isLeftOut = ({ column, value, format }: SentCell) => {
    // 只有数才会被合计算进去，日期不算。
    if (typeof value !== "number" || format) return false;
    const { index } = map.now(column)!;
    const cell = total.cells[index];
    if (!cell?.formula) return typeof cell?.value === "number";
    return isShort(cell, last) ? !canWrite(index) : !countsNewRows(cell.text, total.row, last);
  };
  const skips = added.some(({ cells }) => cells.some(isLeftOut));
  return { ...prepared(steps, skipped), ...(skips ? { totalSkipsRows: true } : {}) };
}

/** 公式里有一段范围正好到 last 为止。 */
const isShort = ({ formula, text }: SheetCell, last: number) =>
  formula && extendRanges(text, last, last + 1) !== null;

function extendStep(
  request: AddRequest,
  places: readonly EditStepPlace[],
  total: TotalRequest["total"],
): EditStep | null {
  if (total.extending.length === 0) return null;
  const { grid, columns } = request;
  const content: TotalRequest = { grid, columns, rows: writtenRows(request), total };
  return stepOf("total-extend", content, places);
}

async function locate(
  target: EditTarget,
  { grid, columns, rows, total }: TotalRequest,
  previous: string | null,
) {
  const info = await readSheetInfo(target, grid);
  const wanted = [
    ...wantedRows(rows, previous),
    { row: total.row, mark: total.mark, changing: total.extending },
  ];
  const sheet = await locateRows(target, info, columns, wanted);
  const found = sheet.found.slice(0, -1);
  const numbers = found.flatMap((one) => (one.state === "found" ? [one.row.row] : []));
  const [from, to] = [Math.min(...numbers), Math.max(...numbers)];
  /** 要扩大的几格公式；text 是扩大之后的，已经包括新的行时为 null。 */
  const formulas = (row: SheetRow) =>
    total.extending.flatMap((id) => {
      const column = sheet.map.now(id);
      const cell = column && row.cells[column.index];
      if (!column || !cell?.formula) return [];
      return [{ column, now: cell.text, text: extendRanges(cell.text, from - 1, to) }];
    });
  return { info, map: sheet.map, found, total: sheet.found.at(-1)!, formulas };
}

export const totalExtendStep: EditOperation<TotalRequest> = {
  async ready(target, request, previous) {
    const { info, found, total, formulas } = await locate(target, request, previous);
    if (total.state !== "found" || found.some(({ state }) => state !== "found"))
      throw new ConnectorError("conflict");
    const writes = formulas(total.row);
    if (writes.length !== request.total.extending.length) throw new ConnectorError("conflict");
    const valueRanges = writes.map(({ column, now, text }) => {
      const at = `${columnName(column.index + 1)}${total.row.row}`;
      return {
        range: `${info.id}!${at}:${at}`,
        values: [[{ type: "formula", text: text ?? now }]],
      };
    });
    return { body: { valueRanges } };
  },

  async check(target, request, step) {
    const { map, found, total, formulas } = await locate(target, request, step.previous);
    const isShorter =
      total.state === "found" && formulas(total.row).some(({ text }) => text !== null);
    const places = step.places.map(({ item }): EditPlaceNow => {
      const { index, writes } = sentAt(request.rows, { item, columnId: null });
      const one = found[index]!;
      if (one.state !== "found") return { state: "gone" };
      const { row } = one;
      const shown = summary(row);
      if (!writes.every((write) => isWritten(write, row.cells[map.now(write.column)?.index ?? -1])))
        return { state: "different", shown };
      if (total.state !== "found") return { state: "unclear" };
      if (isShorter) return { state: "as-before" };
      const place = { kind: "row", gridId: request.grid, rowId: String(row.row) } as const;
      return { state: "as-written", shown, place, mark: markOf(row, map) };
    });
    return { places, receipt: step.previous };
  },

  /** 退回整件事从插入的那一步退；删掉新的行，平台会把公式的范围缩回去。 */
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};
