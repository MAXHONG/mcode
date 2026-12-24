import { ConnectorError, type EditSpot } from "@mcode/shared";
import {
  gridRowRules,
  leadingLines,
  nameColumns,
  rowNameOf,
  type GridCells,
  type GridLine,
} from "../../connectors/gridRows.js";
import { columnLetters, formatArea, parseArea, readCsvPage, type SheetArea } from "../csvPage.js";
import { isObject, type JsonObject, requireList, requireObject, requireText } from "../shape.js";
import type { EditScope } from "./scope.js";
import { readRevision } from "./sheetRevision.js";

/** 在线表格的一张工作表：读格子、分表头、重新找到当时的列和行。行号从 1 开始，列从 0 开始。 */
export interface SheetInfo {
  id: string;
  name: string;
  /** 从 A1 到最后一个有内容的格子；空表为 null。 */
  area: SheetArea | null;
  merges: SheetArea[];
  /** 用户藏起来的行，[从, 到]。 */
  hidden: Array<[number, number]>;
}

export interface SheetCell {
  shown: string;
  /** 公式是公式本身，其余是没有套用显示格式的原值，日期是天数；平台没有给时为 null。 */
  raw: string | null;
  formula: boolean;
}

/** cells 按列排，下标就是列号。 */
export interface SheetRow {
  row: number;
  cells: SheetCell[];
}

export interface SheetColumn {
  id: string;
  name: string;
}

export interface Sheet {
  info: SheetInfo;
  columns: SheetColumn[];
  /** 表头上面写了字的行，见 EditGrid.leading。 */
  leading: ReturnType<typeof leadingLines>;
  /** 第一行数据的行号；只有表头时是表头下面那一行。 */
  first: number;
  /** 有内容的数据行。 */
  body: SheetRow[];
  /** 行名用哪几列，见 gridRows.ts。 */
  naming: number[];
}

/** 找表头只看最前面这些行。 */
const HEAD_ROWS = 100;
/** 平台规定一次最多给这么多格。 */
const CELLS_PER_CALL = 30_000;
/** 再宽、再大的表，核对一次要几分钟。 */
const MAX_COLUMNS = 200;
const MAX_CELLS = 1_500_000;
/** 分几次读的时候一直有人在改，从头读这么多次还不行就算了。 */
const MAX_READS = 3;

export async function readSheetInfo(scope: EditScope, gridId: string): Promise<SheetInfo> {
  const info = await scope.read("sheet", "get_sheet", {
    nodeId: scope.nodeId,
    sheetId: gridId,
    include: ["hidden_rows"],
  });
  const area = usedArea(info);
  if (area && area.right >= MAX_COLUMNS) throw new ConnectorError("document-too-large");
  if (area && area.bottom * (area.right + 1) > MAX_CELLS)
    throw new ConnectorError("document-too-large");
  return {
    id: gridId,
    name: requireText(info, "name"),
    area,
    merges: requireList({ list: info.mergedRanges ?? [] }, "list").map(parseArea),
    hidden: requireList({ list: info.hiddenRows ?? [] }, "list").map((item) => {
      const { startRow, endRow } = requireObject(item);
      if (typeof startRow !== "number" || typeof endRow !== "number")
        throw new ConnectorError("platform-changed");
      return [startRow, endRow];
    }),
  };
}

function usedArea({ nonEmptyRange, lastNonEmptyRow }: JsonObject): SheetArea | null {
  if (lastNonEmptyRow === -1) return null;
  if (!isObject(nonEmptyRange) || !nonEmptyRange.range)
    throw new ConnectorError("platform-changed");
  const { bottom, right } = parseArea(nonEmptyRange.range);
  return { top: 1, left: 0, bottom, right };
}

export const rowsPerCall = ({ right }: SheetArea) => Math.floor(CELLS_PER_CALL / (right + 1));

/** 几行的显示值和公式。平台没有给的行（可能是藏起来的）不在结果里。 */
export async function readSheetRows(
  scope: EditScope,
  info: SheetInfo,
  from: number,
  to: number,
): Promise<SheetRow[]> {
  if (!info.area || from > Math.min(to, info.area.bottom)) return [];
  const area = { ...info.area, top: from, bottom: Math.min(to, info.area.bottom) };
  // 原值后读：和当时比的是它，要尽量新。
  const shown = await readCells(scope, info.id, area, "formatted_value");
  const raw = await readCells(scope, info.id, area, "formula");
  return [...shown].map(([row, texts]) => ({
    row,
    cells: Array.from({ length: area.right + 1 }, (_, column) =>
      toCell(texts[column] ?? "", raw.get(row)?.[column] ?? ""),
    ),
  }));
}

/** 不是公式的格子，用公式方式读到的是原值；以“=”开头的文字，两种方式读到的一样。 */
function toCell(shown: string, raw: string): SheetCell {
  return { shown, raw: raw || null, formula: raw.startsWith("=") && raw !== shown };
}

/** 公式算出来、没有套用显示格式的数，键是行号。只给 AI 读的时候用，写之前比较仍看公式本身。 */
export async function readResults(
  scope: EditScope,
  info: SheetInfo,
  from: number,
  to: number,
): Promise<Map<number, string[]>> {
  return readCells(scope, info.id, { ...info.area!, top: from, bottom: to }, "raw_value");
}

async function readCells(
  scope: EditScope,
  sheetId: string,
  area: SheetArea,
  valueRenderOption: "formula" | "formatted_value" | "raw_value",
): Promise<Map<number, string[]>> {
  const rows = new Map<number, string[]>();
  let { top } = area;
  while (top <= area.bottom) {
    const bottom = Math.min(area.bottom, top + rowsPerCall(area) - 1);
    const page = await scope.read("sheet", "get_range_as_csv", {
      nodeId: scope.nodeId,
      sheetId,
      annotateRowNumbers: false,
      valueRenderOption,
      range: formatArea({ ...area, top, bottom }),
    });
    if (typeof page.hasMore !== "boolean") throw new ConnectorError("platform-changed");
    const records = readCsvPage(page, top);
    for (const { number, cells } of records) rows.set(number, cells);
    const last = records.at(-1)?.number;
    // 说还有，却一行都没有给：再读也是同样的结果。
    if (page.hasMore && last === undefined) throw new ConnectorError("platform-changed");
    top = page.hasMore ? last! + 1 : bottom + 1;
  }
  return rows;
}

/** 整张工作表。要分几次读的，前后不是同一个版本就重来：拼起来会串行。 */
export async function readSheet(scope: EditScope, gridId: string): Promise<Sheet> {
  for (let read = 1; ; read++) {
    const before = await readRevision(scope);
    const info = await readSheetInfo(scope, gridId);
    const rows = await readSheetRows(scope, info, 1, info.area?.bottom ?? 0);
    const single = !info.area || info.area.bottom <= rowsPerCall(info.area);
    if (single || (await readRevision(scope)) === before) return toSheet(info, rows);
    if (read === MAX_READS) throw new ConnectorError("conflict");
  }
}

/** 表头，和要看的那几行。小表一次就能读完，直接给整张。 */
export async function readNear(
  scope: EditScope,
  gridId: string,
  rows: readonly number[],
): Promise<Sheet & { whole: boolean }> {
  const info = await readSheetInfo(scope, gridId);
  const bottom = info.area?.bottom ?? 0;
  if (!info.area || bottom <= rowsPerCall(info.area))
    return { ...toSheet(info, await readSheetRows(scope, info, 1, bottom)), whole: true };
  const from = Math.min(...rows);
  const to = Math.max(...rows);
  const head = await readSheetRows(scope, info, 1, HEAD_ROWS);
  const near = await readSheetRows(scope, info, Math.max(from, HEAD_ROWS + 1), to);
  return { ...toSheet(info, [...head, ...near]), whole: false };
}

/** 只读表头。 */
export async function readSheetHead(scope: EditScope, info: SheetInfo): Promise<Sheet> {
  return toSheet(info, await readSheetRows(scope, info, 1, HEAD_ROWS));
}

function toSheet(info: SheetInfo, rows: readonly SheetRow[]): Sheet {
  const byRow = new Map(rows.map((row) => [row.row, row]));
  const height = Math.min(info.area?.bottom ?? 0, HEAD_ROWS);
  const top = Array.from({ length: height }, (_, index) =>
    (byRow.get(index + 1)?.cells ?? []).map(({ shown }) => shown),
  );
  const merges = info.merges
    .filter((merge) => merge.top <= height)
    .map((merge) => ({ ...merge, top: merge.top - 1, bottom: merge.bottom - 1 }));
  const { names, body, leading } = gridRowRules.split(top, merges);
  const first = (body[0] ?? height) + 1;
  return {
    info,
    columns: names.map((name, index) => ({ id: columnLetters(index), name })),
    leading: leadingLines(top, leading),
    first,
    body: rows.filter((row) => row.row >= first && !isBlankRow(row)),
    naming: nameColumns(top.slice(first - 1).filter((texts) => texts.some((text) => text.trim()))),
  };
}

/** 格式可以把内容藏起来，所以也要看原值。 */
export const isBlankCell = ({ shown, raw }: SheetCell) => !shown.trim() && !raw?.trim();
export const isBlankRow = ({ cells }: SheetRow) => cells.every(isBlankCell);

/** 当时的列现在在哪里。有人插了列时列号会变，按表头文字重新对应；对不上的不能写，也不拿来认行。 */
export interface ColumnMap {
  /** 现在的列号；找不到时为 null。 */
  now(then: string): number | null;
  /** 现在的一列当时叫什么；当时没有的为 null。 */
  was(index: number): string | null;
  lost: string[];
}

export function mapColumns(sheet: Sheet, then: readonly SheetColumn[]): ColumnMap {
  const { columns } = sheet;
  const same = then.every(({ id, name }) =>
    columns.some((column) => column.id === id && column.name === name),
  );
  if (same) {
    const positions = new Map(columns.map(({ id }, index) => [id, index]));
    return {
      now: (id) => positions.get(id) ?? null,
      was: (index) => columnLetters(index),
      lost: [],
    };
  }
  const found = new Map(
    then.map((column) => {
      const id = gridRowRules.locateColumn(columns, column);
      const index = columns.findIndex((one) => one.id === id);
      return [column.id, index === -1 ? null : index];
    }),
  );
  const back = new Map([...found].flatMap(([id, index]) => (index === null ? [] : [[index, id]])));
  return {
    now: (id) => found.get(id) ?? null,
    was: (index) => back.get(index) ?? null,
    lost: [...found].flatMap(([id, index]) => (index === null ? [id] : [])),
  };
}

/** 一行按当时的列编号写；认行、比较都用它。比的是原值：2.6 改成 3，显示的可能都是“3”。 */
export function gridCells({ cells }: SheetRow, map?: ColumnMap): GridCells {
  return Object.fromEntries(
    cells.flatMap(({ shown, raw, formula }, index) => {
      const id = map ? map.was(index) : columnLetters(index);
      if (id === null) return [];
      return [[id, { text: raw ?? shown, ...(formula ? { formula: true as const } : {}) }]];
    }),
  );
}

export const markOf = (row: SheetRow) => gridRowRules.mark(gridCells(row));

export interface WantedRow {
  row: number;
  mark: string;
  /** 这一行要改的列，按当时的编号。 */
  changing: readonly string[];
}

export type LocatedRow =
  | { state: "found"; row: SheetRow; moved: boolean }
  | { state: "missing" | "ambiguous" };

export interface LocatedRows {
  sheet: Sheet;
  map: ColumnMap;
  found: LocatedRow[];
}

/** 重新找到这几行。大表先只读表头和原来行号的那几行，有找不到的再读整张。 */
export async function locateRows(
  scope: EditScope,
  gridId: string,
  columns: readonly SheetColumn[],
  wanted: readonly WantedRow[],
): Promise<LocatedRows> {
  const near = await readNear(
    scope,
    gridId,
    wanted.map(({ row }) => row),
  );
  const located = locateIn(near, columns, wanted);
  const settled = located.found.every((one) => one.state === "found" && !one.moved);
  if (near.whole || settled) return located;
  return locateIn(await readSheet(scope, gridId), columns, wanted);
}

export function locateIn(
  sheet: Sheet,
  columns: readonly SheetColumn[],
  wanted: readonly WantedRow[],
): LocatedRows {
  const map = mapColumns(sheet, columns);
  const lines: GridLine[] = sheet.body.map((row) => ({
    rowId: String(row.row),
    cells: gridCells(row, map),
  }));
  const found = wanted.map(({ row, mark, changing }): LocatedRow => {
    const ignored = new Set([...changing, ...map.lost]);
    const result = gridRowRules.locate(lines, String(row), mark, ignored);
    return result.state === "found" ? { ...result, row: sheet.body[result.index]! } : result;
  });
  return { sheet, map, found };
}

const BLANK_MARK = gridRowRules.mark({});

/** 这个位置上是不是当时那一行；当时是空行的，现在也要空着。 */
export function isSameRow(mark: string, row: SheetRow | undefined): boolean {
  if (mark === BLANK_MARK) return !row || isBlankRow(row);
  if (!row) return false;
  const rowId = String(row.row);
  const line = { rowId, cells: gridCells(row) };
  return gridRowRules.locate([line], rowId, mark, new Set()).state === "found";
}

/** 列被人挪过：写的位置是按列号给的，对不上就不能写。 */
export function hasColumns(sheet: Sheet, columns: readonly SheetColumn[]): boolean {
  return (
    sheet.columns.length === columns.length &&
    columns.every(({ name }, index) => sheet.columns[index]!.name === name)
  );
}

export function rowNumber(rowId: string): number {
  const row = Number(rowId);
  if (!Number.isInteger(row) || row < 1) throw new ConnectorError("invalid-request");
  return row;
}

/** 压住这一格的合并区域。 */
export function mergeAt({ merges }: SheetInfo, row: number, column: number): SheetArea | undefined {
  return merges.find(
    ({ top, bottom, left, right }) =>
      row >= top && row <= bottom && column >= left && column <= right,
  );
}

export const cellAt = ({ cells }: SheetRow, column: number): SheetCell =>
  cells[column] ?? { shown: "", raw: null, formula: false };

/** 给人看的位置；那一行已经找不到时只有行号。 */
export function rowSpot(sheet: Sheet, row: SheetRow | number): EditSpot & { kind: "row" } {
  const grid = sheet.info.name;
  if (typeof row === "number") return { kind: "row", grid, row, name: "" };
  return { kind: "row", grid, row: row.row, name: nameOf(row, sheet.naming) };
}

export const nameOf = ({ cells }: SheetRow, naming: readonly number[]) =>
  rowNameOf(
    cells.map(({ shown }) => shown),
    naming,
  );

export function cellSpot(
  sheet: Sheet,
  row: SheetRow | number,
  column: string | undefined,
): EditSpot {
  return { ...rowSpot(sheet, row), kind: "cell", column: column || null };
}

/** 按内容找不到当时那一行：原来的位置上还有内容，就是被人改过。 */
export function whyMissing({ body }: Sheet, row: number): "changed-by-others" | "gone" {
  return body.some((one) => one.row === row) ? "changed-by-others" : "gone";
}
