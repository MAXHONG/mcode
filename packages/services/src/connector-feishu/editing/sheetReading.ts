import type { EditColumn, EditGrid, EditPage, GridRow } from "#src/connectors/editingData.js";
import { rawNumber } from "#src/connectors/gridRows.js";
import type { EditTarget } from "./operation.js";
import {
  bodyOf,
  headOf,
  mapColumns,
  markOf,
  readSheetInfo,
  readSheetInfos,
  readTop,
  readWhole,
  type SheetCell,
  type SheetHead,
  type SheetInfo,
  type SheetRow,
} from "./sheetGrid.js";
import { nameOf } from "./sheetPlaces.js";
import { countFloatImages, filteredRows, readDropdowns } from "./sheetRules.js";
import { filledShown, typeOfColumn } from "./sheetValues.js";
import { columnName } from "../spreadsheet.js";

export async function sheetGrids(target: EditTarget): Promise<EditGrid[]> {
  const { sheets } = await readSheetInfos(target);
  const grids: EditGrid[] = [];
  // 一张一张读：几十张工作表同时读会挤掉别的请求。
  for (const info of sheets) {
    const grid = { id: info.id, name: info.name, rowCount: null };
    // 读不了的也要列出来，不然会把整份说成读全了。
    if (info.embedded) grids.push({ ...grid, columns: [], unsupported: true });
    else grids.push({ ...grid, ...(await readSheetTop(target, info)) });
  }
  return grids;
}

async function readSheetTop(
  target: EditTarget,
  info: SheetInfo,
): Promise<Pick<EditGrid, "columns" | "leading">> {
  const { rows } = await readTop(target, info);
  const head = headOf(info, rows);
  return {
    columns: await columnsOf(target, info, head, bodyOf(head, rows)),
    ...(head.leading.length > 0 ? { leading: head.leading } : {}),
  };
}

/** 类型按前几十行的内容判断；既没有列名、也没有内容的列不给。 */
async function columnsOf(
  target: EditTarget,
  info: SheetInfo,
  head: SheetHead,
  body: readonly SheetRow[],
): Promise<EditColumn[]> {
  const dropdownAt = await readDropdowns(target, info, [head.first]);
  return head.columns.flatMap(({ id, name, index }) => {
    if (!name && body.every(({ cells }) => !cells[index]?.text)) return [];
    const dropdown = dropdownAt(head.first, index);
    // 查不到选项时照内容给类型；真要写的时候会再查，还查不到就不写。
    if (!dropdown || dropdown === "unknown")
      return [{ id, name, type: typeOfColumn(body, index), writable: true }];
    const type = dropdown.multiple ? "options" : "option";
    return [{ id, name, type, writable: true, options: dropdown.names }];
  });
}

/** 表头、合并和版本要看完整张才对得上，所以一次给完。 */
export async function sheetRows(target: EditTarget, gridId: string): Promise<EditPage<GridRow>> {
  const info = await readSheetInfo(target, gridId);
  const { rows } = await readWhole(target, info, true);
  const pictures = await countFloatImages(target, info);
  const filtered = await filteredRows(target, info);
  const head = headOf(info, rows);
  const map = mapColumns(head, []);
  const merged = filledShown(info, rows);
  const body = bodyOf(head, rows);
  const items = body.map((line): GridRow => {
    const cells = Array.from(
      { length: Math.max(line.cells.length, head.columns.length) },
      (_, i) => {
        const cell = line.cells[i];
        const shown = cell?.shown || merged.get(`${line.row}:${i}`) || "";
        const formula = cell?.formula ? { formula: true as const } : {};
        const raw = cell && storedNumber(cell);
        const stored = raw === undefined ? {} : { raw };
        return [columnName(i + 1), { shown, ...formula, ...stored }] as const;
      },
    );
    return {
      rowId: String(line.row),
      row: line.row,
      name: nameOf(line, head.naming),
      cells: Object.fromEntries(cells.filter(([, { shown, formula }]) => shown || formula)),
      mark: markOf(line, map),
      ...(filtered.has(line.row) ? { hidden: true as const } : {}),
    };
  });
  const unread = body.flatMap(({ cells }) => cells).filter((cell) => cell.unread).length;
  const gap = info.tooWide ? "too-wide" : pictures === null ? "pictures-unchecked" : null;
  return {
    items,
    nextCursor: null,
    unread: unread + (pictures ?? 0),
    ...(gap ? { gap } : {}),
  };
}

/** 平台上存的是数的才算；公式看算出来的。 */
function storedNumber({ shown, formula, value, result }: SheetCell): number | undefined {
  const stored = formula ? result : value;
  return typeof stored === "number" ? rawNumber(shown, stored) : undefined;
}
