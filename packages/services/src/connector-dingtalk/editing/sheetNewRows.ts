import { z } from "zod";
import type { EditChange, EditStepPlace, SkippedPlace } from "../../connectors/editingData.js";
import { rowNameOf } from "../../connectors/gridRows.js";
import { columnIndex, columnLetters } from "../csvPage.js";
import { skip, skipPlace } from "./plan.js";
import type { EditScope } from "./scope.js";
import { type DropdownArea, readDropdowns } from "./sheetFacts.js";
import { mapColumns, type Sheet } from "./sheetGrid.js";
import { dateSample } from "./sheetText.js";
import {
  type CellFacts,
  cellWrite,
  cellWriteSchema,
  isUnwritable,
  PLAIN_CELL,
} from "./sheetValues.js";

/** 要加的行：每一格写什么、给人看成什么样。接在最后和插在合计上面都用它。 */

export const newCellSchema = z.object({ at: z.string(), write: cellWriteSchema });
export type NewCell = z.infer<typeof newCellSchema>;

export interface NewRow {
  cells: NewCell[];
  place: EditStepPlace;
}

type AddRows = Extract<EditChange, { action: "add-rows" }>;

export async function planNewRows(
  scope: EditScope,
  sheet: Sheet,
  { gridId, columns, items }: AddRows,
): Promise<{ added: NewRow[]; skipped: SkippedPlace[] }> {
  const map = mapColumns(sheet, columns);
  const { info } = sheet;
  const dropdowns = info.area
    ? await readDropdowns(scope, gridId, {
        ...info.area,
        top: Math.min(sheet.first, info.area.bottom),
      })
    : [];
  const skipped: SkippedPlace[] = [];
  const added: NewRow[] = [];
  for (const [item, { values }] of items.entries()) {
    const cells: NewCell[] = [];
    let bad: SkippedPlace | null = null;
    for (const [columnId, value] of Object.entries(values)) {
      if (value.kind === "empty") continue;
      const column = map.now(columnId);
      const name = columns.find(({ id }) => id === columnId)?.name || null;
      const spot = { kind: "cell", grid: info.name, row: null, name: "", column: name } as const;
      if (column === null) {
        bad = skip(item, spot, "column-changed", { columnId });
        break;
      }
      const write = cellWrite(value, factsBelow(dropdowns, column), dateSample(sheet.body, column));
      // 官方说明：加行的接口不写公式。公式里的行号也要等加好了才知道。
      if (isUnwritable(write) || write.expected.how === "formula") {
        const { reason, expects } = isUnwritable(write)
          ? write
          : { reason: "invalid-value" as const, expects: undefined };
        bad = skip(item, spot, reason, { columnId, ...(expects ? { expects } : {}) });
        break;
      }
      if (write.expected.text) cells.push({ at: columnLetters(column), write });
    }
    const place = newPlace(sheet, item, cells);
    if (bad) skipped.push(bad);
    // 一格都没有内容的行，加了也认不出来。
    else if (cells.length === 0) skipped.push(skipPlace(item, place, "unchanged"));
    else added.push({ cells, place });
  }
  return { added, skipped };
}

/** 新的一行还没有下拉列表，按这一列最下面的来。 */
function factsBelow(dropdowns: readonly DropdownArea[], column: number): CellFacts {
  const [lowest] = dropdowns
    .filter(({ area }) => column >= area.left && column <= area.right)
    .toSorted((left, right) => right.area.bottom - left.area.bottom);
  return lowest ? { ...PLAIN_CELL, dropdown: { names: lowest.names } } : PLAIN_CELL;
}

function newPlace(
  { info, columns, naming }: Sheet,
  item: number,
  cells: readonly NewCell[],
): EditStepPlace {
  const texts = new Map(cells.map(({ at, write }) => [columnIndex(at), write.expected.text]));
  const shown = columns.map((_, column) => texts.get(column) ?? "");
  return {
    item,
    columnId: null,
    spot: { kind: "row", grid: info.name, row: null, name: rowNameOf(shown, naming) },
    place: null,
    before: null,
    after: shown.filter(Boolean).join(" | "),
    restore: null,
    undoable: true,
  };
}
