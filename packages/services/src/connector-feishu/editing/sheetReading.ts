import type { EditColumn, EditGrid, EditPage, GridRow } from "#src/connectors/editingData.js";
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
  type SheetInfo,
} from "./sheetGrid.js";
import { nameOf } from "./sheetPlaces.js";
import { filteredRows, readDropdowns } from "./sheetRules.js";
import { filledShown, typeOfColumn } from "./sheetValues.js";
import { columnName } from "../spreadsheet.js";

export async function sheetGrids(target: EditTarget): Promise<EditGrid[]> {
  const { sheets } = await readSheetInfos(target);
  const grids: EditGrid[] = [];
  // 一张一张读：几十张工作表同时读会挤掉别的请求。
  for (const info of sheets) {
    const columns = await readSheetColumns(target, info);
    grids.push({ id: info.id, name: info.name, columns, rowCount: null });
  }
  return grids;
}

/** 类型按前几十行的内容判断；既没有列名、也没有内容的列不给。 */
async function readSheetColumns(target: EditTarget, info: SheetInfo): Promise<EditColumn[]> {
  const { rows } = await readTop(target, info);
  const head = headOf(info, rows);
  const body = bodyOf(head, rows);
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
  const { rows } = await readWhole(target, info);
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
        return [columnName(i + 1), { shown, ...formula }] as const;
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
  return { items, nextCursor: null, unread };
}
