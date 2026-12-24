import { ConnectorError } from "@mcode/shared";
import type { EditPlaceNow, EditStep, EditStepPlace } from "#src/connectors/editingData.js";
import { columnName } from "../spreadsheet.js";
import { skipAll, stepOf, type EditOperation, type EditTarget } from "./operation.js";
import { locateRows, markOf, readSheetInfo, type ThenColumn, type WantedRow } from "./sheetGrid.js";
import { sentAt, summary } from "./sheetPlaces.js";
import { isFormatted, isWritten, type SentCell } from "./sheetValues.js";

/** 上一步写好的一行。 */
export interface WrittenRow {
  /** 新加的行写进去之前没有行号，用上一步的回执。 */
  row: number | null;
  /** 上一步写完之后这一行的摘要。 */
  mark: string;
  cells: SentCell[];
}

interface FormatRequest {
  grid: string;
  columns: readonly ThenColumn[];
  rows: WrittenRow[];
}

/** 没有要设格式的格子时为 null。 */
export function formatStep(
  request: FormatRequest,
  places: readonly EditStepPlace[],
): EditStep | null {
  const needed = request.rows.some(({ cells }) => cells.some(({ format }) => format));
  return needed ? stepOf("cells-format", request, places) : null;
}

/** 上一步写好的几行；行号没有记下来的，用上一步的回执。 */
export function wantedRows(rows: readonly WrittenRow[], previous: string | null): WantedRow[] {
  const numbers = previous?.split(",").map(Number) ?? [];
  return rows.map(({ row, mark, cells }, index) => ({
    row: row ?? numbers[index] ?? 0,
    mark,
    // 平台读出来的写法可能和写进去的不完全一样。
    changing: cells.filter(({ compare }) => compare !== "text").map(({ column }) => column),
  }));
}

async function locate(
  target: EditTarget,
  { grid, columns, rows }: FormatRequest,
  previous: string | null,
) {
  const info = await readSheetInfo(target, grid);
  return { info, sheet: await locateRows(target, info, columns, wantedRows(rows, previous)) };
}

export const sheetFormatStep: EditOperation<FormatRequest> = {
  async ready(target, request, previous) {
    const { info, sheet } = await locate(target, request, previous);
    const ranges = new Map<string, string[]>();
    for (const [index, { cells }] of request.rows.entries()) {
      const found = sheet.found[index]!;
      if (found.state !== "found") throw new ConnectorError("conflict");
      for (const write of cells) {
        const column = sheet.map.now(write.column);
        if (!column || !isWritten(write, found.row.cells[column.index]))
          throw new ConnectorError("conflict");
        if (!write.format) continue;
        const cell = `${columnName(column.index + 1)}${found.row.row}`;
        const others = ranges.get(write.format) ?? [];
        ranges.set(write.format, [...others, `${info.id}!${cell}:${cell}`]);
      }
    }
    const data = [...ranges].map(([formatter, at]) => ({ ranges: at, style: { formatter } }));
    return { body: { data } };
  },

  async check(target, request, step) {
    const { info, sheet } = await locate(target, request, step.previous);
    const places = step.places.map(({ item, columnId }): EditPlaceNow => {
      const { writes, index } = sentAt(request.rows, { item, columnId });
      const found = sheet.found[index]!;
      const at = writes.map(({ column }) => sheet.map.now(column));
      if (found.state !== "found" || at.includes(null)) return { state: "gone" };
      const cells = at.map((column) => found.row.cells[column!.index]);
      const shown = columnId === null ? summary(found.row) : (cells[0]?.shown ?? "");
      if (!writes.every((write, i) => isWritten(write, cells[i])))
        return { state: "different", shown };
      if (writes.some(({ format }, i) => format && !isFormatted(cells[i]!)))
        return { state: "as-before" };
      const row = { kind: "row", gridId: info.id, rowId: String(found.row.row) } as const;
      const mark = markOf(found.row, sheet.map);
      return { state: "as-written", shown, place: columnId === null ? row : null, mark };
    });
    return { places, receipt: step.previous };
  },

  /** 退回整件事从写内容的那一步退。 */
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};
