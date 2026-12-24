import { ConnectorError } from "@mcode/shared";
import { gridRowRules, rawNumber } from "../../connectors/gridRows.js";
import type {
  EditColumn,
  EditGrid,
  EditOutline,
  EditPage,
  GridRow,
} from "../../connectors/editingData.js";
import { columnLetters } from "../csvPage.js";
import { requireId, requireList, requireObject } from "../shape.js";
import type { EditScope } from "./scope.js";
import { readDropdowns } from "./sheetFacts.js";
import { filteredRows } from "./sheetFilter.js";
import {
  gridCells,
  isBlankRow,
  nameOf,
  readResults,
  readSheetHead,
  readSheetInfo,
  readSheetRows,
  rowsPerCall,
  type Sheet,
  type SheetInfo,
  type SheetRow,
} from "./sheetGrid.js";
import { countCellPictures, countFloatImages } from "./sheetPictures.js";
import { readRevision } from "./sheetRevision.js";
import { numberOf, typeOfColumn } from "./sheetText.js";

/** 读在线表格：有哪些工作表和列，再一页一页读数据行。 */

export async function readSheetOutline(scope: EditScope): Promise<EditOutline> {
  const listed = requireList(
    await scope.read("sheet", "get_all_sheets", { nodeId: scope.nodeId }),
    "sheets",
  );
  const grids: EditGrid[] = [];
  for (const item of listed.map(requireObject)) {
    const id = requireId(item, "sheetId");
    const sheet = await readSheetHead(scope, await readSheetInfo(scope, id));
    grids.push({
      id,
      name: sheet.info.name,
      columns: await describeColumns(scope, sheet),
      // 中间的空行这里还不知道，读到的行才是准数。
      rowCount: null,
      ...(sheet.leading.length > 0 ? { leading: sheet.leading } : {}),
    });
  }
  return { headings: [], grids };
}

async function describeColumns(scope: EditScope, sheet: Sheet): Promise<EditColumn[]> {
  const { info, columns, first, body } = sheet;
  const dropdowns = info.area
    ? await readDropdowns(scope, info.id, { ...info.area, top: Math.min(first, info.area.bottom) })
    : [];
  return columns.map(({ id, name }, index) => {
    const own = dropdowns.filter(({ area }) => index >= area.left && index <= area.right);
    const options = [...new Set(own.flatMap(({ names }) => names ?? []))];
    return {
      id,
      name,
      type: own.length > 0 ? "option" : typeOfColumn(body, index),
      writable: true,
      ...(options.length > 0 ? { options } : {}),
    };
  });
}

/** 一页最多这么多行，不超过平台一次能给的格数。 */
const ROWS_PER_PAGE = 5_000;

interface Position {
  revision: number;
  first: number;
  next: number;
  naming: number[];
}

export async function readRows(
  scope: EditScope,
  { gridId, cursor }: { gridId: string; cursor: string | null },
): Promise<EditPage<GridRow>> {
  const revision = await readRevision(scope);
  const position = cursor === null ? null : readPosition(cursor);
  // 前几页读完之后有人改过，再接着读会漏行或重复。
  if (position && position.revision !== revision) throw new ConnectorError("conflict");
  const info = await readSheetInfo(scope, gridId);
  if (!info.area) {
    const floating = await countFloatImages(scope, gridId);
    return { items: [], nextCursor: null, ...unreadOf(0, [floating]) };
  }
  const { bottom } = info.area;
  const { first, naming } = position ?? (await readSheetHead(scope, info));
  const from = position?.next ?? first;
  const to = Math.min(bottom, from + Math.min(ROWS_PER_PAGE, rowsPerCall(info.area)) - 1);
  // 合并过的格子只有左上角有内容，从它那一行读起才能补到下面几行。
  const above = info.merges
    .filter((merge) => merge.top < from && merge.bottom >= from && merge.top >= first)
    .map(({ top }) => top);
  const rows = await readSheetRows(scope, info, Math.min(from, ...above), to);
  const filter = await scope.read("sheet", "get_filter", {
    nodeId: scope.nodeId,
    sheetId: gridId,
  });
  // 公式那一格另外读到的是公式本身；显示成数的，要知道没有四舍五入之前是多少，合计才对。
  const results = rows.some(({ cells }) =>
    cells.some(({ shown, formula }) => formula && numberOf(shown)),
  )
    ? await readResults(scope, info, from, to)
    : null;
  const own = rows.filter(({ row }) => row >= from);
  const pictures = [await countCellPictures(scope, gridId, own)];
  if (to >= bottom) pictures.push(await countFloatImages(scope, gridId));
  if (to >= bottom && (await readRevision(scope)) !== revision)
    throw new ConnectorError("conflict");
  const items = toGridRows(info, rows, filteredRows(filter, rows), naming, results).filter(
    ({ row }) => row! >= from,
  );
  const next: Position = { revision, first, next: to + 1, naming };
  return {
    items,
    nextCursor: to < bottom ? JSON.stringify(next) : null,
    ...unreadOf(Math.max(to - from + 1 - own.length, 0), pictures),
  };
}

/** pictures 里的 null 是没有查清。 */
function unreadOf(
  missing: number,
  pictures: ReadonlyArray<number | null>,
): Pick<EditPage<GridRow>, "unread" | "gap"> {
  return {
    unread: pictures.reduce<number>((sum, count) => sum + (count ?? 0), missing),
    ...(pictures.includes(null) ? { gap: "pictures-unchecked" as const } : {}),
  };
}

function readPosition(cursor: string): Position {
  try {
    return JSON.parse(cursor) as Position;
  } catch {
    throw new ConnectorError("invalid-request");
  }
}

function toGridRows(
  info: SheetInfo,
  rows: readonly SheetRow[],
  filtered: ReadonlySet<number>,
  naming: readonly number[],
  results: ReadonlyMap<number, string[]> | null,
): GridRow[] {
  const filled = filledShown(info, rows);
  return rows
    .filter((row) => !isBlankRow(row))
    .map((row) => ({
      rowId: String(row.row),
      row: row.row,
      name: nameOf(row, naming),
      cells: Object.fromEntries(
        row.cells.flatMap(({ shown, raw, formula }, index) => {
          const text = shown || (filled.get(`${row.row}:${index}`) ?? "");
          if (!text && !formula) return [];
          const stored = formula ? (results?.get(row.row)?.[index] ?? null) : raw;
          const number = rawNumber(shown, stored);
          const cell = {
            shown: text,
            ...(formula ? { formula: true as const } : {}),
            ...(number === undefined ? {} : { raw: number }),
          };
          return [[columnLetters(index), cell]];
        }),
      ),
      mark: gridRowRules.mark(gridCells(row)),
      ...(filtered.has(row.row) ||
      info.hidden.some(([from, to]) => row.row >= from && row.row <= to)
        ? { hidden: true as const }
        : {}),
    }));
}

/**
 * 合并过的格子只有左上角有内容，给人看和筛选时补到下面每一行，规则和资料库相同：合并的金额属于整组，
 * 只补首列，否则合计会翻倍。
 */
function filledShown(info: SheetInfo, rows: readonly SheetRow[]): Map<string, string> {
  const filled = new Map<string, string>();
  const byRow = new Map(rows.map((row) => [row.row, row]));
  const firstColumn = Math.min(
    ...rows.map(({ cells }) => cells.findIndex(({ shown }) => shown)).filter((at) => at >= 0),
  );
  for (const { top, bottom, left } of info.merges) {
    const value = byRow.get(top)?.cells[left]?.shown.trim();
    if (!value || (left !== firstColumn && numberOf(value))) continue;
    for (let row = top + 1; row <= Math.min(bottom, rows.at(-1)!.row); row++)
      filled.set(`${row}:${left}`, value);
  }
  return filled;
}
