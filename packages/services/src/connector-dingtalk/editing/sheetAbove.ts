import { ConnectorError } from "@mcode/shared";
import type { EditChange, PreparedChange } from "../../connectors/editingData.js";
import { countsNewRows } from "../../connectors/gridRows.js";
import { columnIndex } from "../csvPage.js";
import { prepared, skipPlace } from "./plan.js";
import type { EditScope } from "./scope.js";
import { cellAt, locateIn, readSheet, rowNumber, type SheetRow } from "./sheetGrid.js";
import { type NewRow, planNewRows } from "./sheetNewRows.js";
import { insertSteps } from "./sheetRowSteps.js";
import { storedNumber } from "./sheetText.js";
import { isCode } from "./sheetValues.js";

type AddRows = Extract<EditChange, { action: "add-rows" }>;

/**
 * 新的行插在合计上面。平台只能先加空行再填，所以是两步；填的那一步顺带把合计公式的范围扩到新的行，平台
 * 不会自己扩：范围正好到最后一行数据为止，新的行加在它外面。
 */
export async function prepareRowsAbove(
  scope: EditScope,
  change: AddRows,
  above: NonNullable<AddRows["above"]>,
): Promise<PreparedChange> {
  const sheet = await readSheet(scope, change.gridId);
  const wanted = { row: rowNumber(above.rowId), mark: above.seen, changing: [] };
  const [found] = locateIn(sheet, change.columns, [wanted]).found;
  if (found?.state !== "found") throw new ConnectorError("conflict");
  const total = found.row;
  const { added, skipped } = await planNewRows(scope, sheet, change);
  // 合计上面空着一行的，那一行留在合计上面，新的行接着数据，范围才接得上。
  const last = sheet.body.findLast(({ row }) => row < total.row)?.row ?? sheet.first - 1;
  // 插在一片合并的格子中间，新的行会被它盖住。
  if (sheet.info.merges.some(({ top, bottom }) => top <= last && bottom > last)) {
    const covered = added.map(({ place }) => skipPlace(place.item, place, "merged-cell"));
    return prepared([], [...skipped, ...covered]);
  }
  const steps = insertSteps(
    sheet,
    last + 1,
    added.map(({ cells, place }) => {
      const writes = new Map(cells.map(({ at, write }) => [columnIndex(at), write]));
      return { place, content: sheet.columns.map((_, column) => writes.get(column) ?? null) };
    }),
    { total },
  );
  const skips = added.some((row) => isLeftOut(row, total, last));
  return { ...prepared(steps, skipped), ...(skips ? { totalSkipsRows: true } : {}) };
}

/** 新的行里填了数，这一列的合计却是写死的，或看不出是对上面这些行求和。 */
function isLeftOut({ cells }: NewRow, total: SheetRow, last: number): boolean {
  return cells.some(({ at, write }) => {
    if (storedNumber(write.expected.text) === null || isCode(write)) return false;
    const { raw, shown, formula } = cellAt(total, columnIndex(at));
    return formula ? !countsNewRows(raw!, total.row, last) : storedNumber(raw ?? shown) !== null;
  });
}
