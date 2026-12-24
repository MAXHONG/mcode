import { isLocalFailure } from "../apiErrors.js";
import { fieldsOf, flagOf, listOf, platformChanged, textOf } from "../payload.js";
import { writeRoute } from "../writeRoutes.js";
import { chunks, type EditTarget } from "./operation.js";
import type { SheetInfo } from "./sheetGrid.js";
import type { Dropdown } from "./sheetValues.js";
import { columnName } from "../spreadsheet.js";

/** 行号从 1 开始，列从 0 开始。 */
type CellTest = (row: number, column: number) => boolean;

/** 被合并进别的格子，写了也看不到。 */
export function coveredCells({ merges }: SheetInfo): CellTest {
  return (row, column) =>
    merges.some(
      ({ top, bottom, left, right }) =>
        row - 1 >= top &&
        row - 1 <= bottom &&
        column >= left &&
        column <= right &&
        (row - 1 !== top || column !== left),
    );
}

/** 有几行合在一起，删其中一行会破坏它。 */
export function crossesMerge({ merges }: SheetInfo, from: number, to: number): boolean {
  return merges.some(({ top, bottom }) => {
    const [first, last] = [top + 1, bottom + 1];
    const touched = first <= to && last >= from;
    return touched && last > first && (first < from || last > to);
  });
}

/** 在这一行上面插入，会落在一片合并的格子中间，新的行被它盖住。 */
export function splitsMerge({ merges }: SheetInfo, row: number): boolean {
  return merges.some(({ top, bottom }) => top + 1 < row && row <= bottom + 1);
}

/** 保护范围和下拉选项都要修改授权才读得到。 */
async function canReadRules({ api, scope }: EditTarget): Promise<boolean> {
  const { scopes } = await api.account(scope);
  return scopes.includes(writeRoute("sheet-values").scope);
}

/** 平台一次最多查 5 个。 */
const LOCKS_PER_REQUEST = 5;

/** 本人改不了的格子。说不清能不能改的不算，真写的时候平台会拒绝。 */
export async function lockedCells(
  target: EditTarget,
  info: SheetInfo,
  owner: string | null,
): Promise<CellTest> {
  if (info.locks.length === 0 || !(await canReadRules(target))) return () => false;
  const self = await target.people.self(target.scope);
  if (owner === self) return () => false;
  const closed = new Set<string>();
  for (const part of chunks(info.locks, LOCKS_PER_REQUEST))
    for (const [id, editors] of await readEditors(
      target,
      part.map(({ id }) => id),
    ))
      if (!editors.includes(self)) closed.add(id);
  const areas = info.locks.filter(({ id }) => closed.has(id)).map(({ area }) => area);
  return (row, column) =>
    areas.some((area) => {
      if (!area) return true;
      const at = area.along === "ROWS" ? row : column + 1;
      return at >= area.from && at <= area.to;
    });
}

async function readEditors(
  target: EditTarget,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const data = await optionally(target, {
    route: "sheet-protection",
    path: `/sheets/v2/spreadsheets/${target.document}/protected_range_batch_get`,
    query: { protectIds: ids.join(","), memberType: "openId" },
  });
  return new Map(
    listOf(data?.protectedRanges ?? []).map((item) => {
      const { protectId, editors } = fieldsOf(item);
      const users = listOf(fieldsOf(editors ?? {}).users ?? []);
      return [textOf(protectId), users.map((user) => textOf(fieldsOf(user).memberId))];
    }),
  );
}

/** unknown 是查不出来：当成没有下拉，就会把没有的选项写进去。 */
export type DropdownAt = (row: number, column: number) => Dropdown | "unknown" | undefined;

/** 平台一次最多查这么大一块，超过的整个拒绝。 */
const DROPDOWN_BLOCK = { rows: 5_000, columns: 100 };

/** 要用到的几行上有哪些下拉。 */
export async function readDropdowns(
  target: EditTarget,
  info: SheetInfo,
  rows: readonly number[],
): Promise<DropdownAt> {
  if (!(await canReadRules(target))) return () => undefined;
  const found: Array<{ covers: CellTest; dropdown: Dropdown | "unknown" }> = [];
  for (const block of blocksOf(info, rows)) {
    const { top, bottom, left, right } = block;
    const range = `${info.id}!${columnName(left + 1)}${top}:${columnName(right + 1)}${bottom}`;
    const data = await optionally(target, {
      route: "sheet-dropdowns",
      path: `/sheets/v2/spreadsheets/${target.document}/dataValidation`,
      query: { range, dataValidationType: "list" },
    });
    if (data) found.push(...listOf(data.dataValidations ?? []).map(dropdownOf));
    else
      found.push({
        dropdown: "unknown",
        covers: (row, column) => row >= top && row <= bottom && column >= left && column <= right,
      });
  }
  return (row, column) => found.find(({ covers }) => covers(row, column))?.dropdown;
}

/** 这几行分成几块来查；行号从 1 开始，列从 0 开始，两端都含。 */
function blocksOf(info: SheetInfo, rows: readonly number[]) {
  const wanted = rows.filter((row) => row >= 1 && row <= info.rows);
  const bands = Map.groupBy(wanted, (row) => Math.ceil(row / DROPDOWN_BLOCK.rows));
  return [...bands.values()].flatMap((band) => {
    const [top, bottom] = [Math.min(...band), Math.max(...band)];
    const count = Math.ceil(info.columns / DROPDOWN_BLOCK.columns);
    return Array.from({ length: count }, (_, index) => {
      const left = index * DROPDOWN_BLOCK.columns;
      const right = Math.min(left + DROPDOWN_BLOCK.columns, info.columns) - 1;
      return { top, bottom, left, right };
    });
  });
}

function dropdownOf(item: unknown): { covers: CellTest; dropdown: Dropdown } {
  const { conditionValues, options, ranges } = fieldsOf(item);
  const dropdown: Dropdown = {
    names: listOf(conditionValues ?? []).map(String),
    multiple: flagOf(fieldsOf(options ?? {}).multipleValues ?? false),
  };
  const areas = listOf(ranges ?? []).map((one) => areaOf(textOf(one)));
  return { covers: (row, column) => areas.some((area) => area(row, column)), dropdown };
}

/** “工作表!A2:B10”，行号可以省略。 */
function areaOf(range: string): CellTest {
  const match = /!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/u.exec(range);
  if (!match) throw platformChanged();
  const [, left = "", top, right, bottom] = match;
  const [from, to] = [columnIndex(left), columnIndex(right ?? left)];
  const first = top ? Number(top) : 1;
  const end = right ? Infinity : first;
  const last = bottom ? Number(bottom) : end;
  return (row, column) => column >= from && column <= to && row >= first && row <= last;
}

/** A 是 0，AA 是 26。 */
function columnIndex(name: string): number {
  return [...name].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

/** 现在被筛掉、用户在网页上看不到的行。 */
export async function filteredRows(
  target: EditTarget,
  info: SheetInfo,
): Promise<ReadonlySet<number>> {
  const data = await optionally(target, {
    route: "sheet-filter",
    path: `/sheets/v3/spreadsheets/${target.document}/sheets/${info.id}/filter`,
  });
  const filter = data?.sheet_filter_info ? fieldsOf(data.sheet_filter_info) : {};
  return new Set(listOf(filter.filtered_out_rows ?? []).map(Number));
}

/** 浮在格子上面的图片有几张；它们不属于哪一格，读格子的接口看不到。没有查清时为 null。 */
export async function countFloatImages(
  target: EditTarget,
  info: SheetInfo,
): Promise<number | null> {
  const data = await optionally(target, {
    route: "sheet-float-images",
    path: `/sheets/v3/spreadsheets/${target.document}/sheets/${info.id}/float_images/query`,
  });
  return data && listOf(data.items ?? []).length;
}

/** 读不到只是少一点说明，不影响读和改。 */
async function optionally(
  { api, scope }: EditTarget,
  request: Parameters<EditTarget["api"]["data"]>[0],
) {
  try {
    return await api.data(request, scope);
  } catch (error) {
    if (!isLocalFailure(error)) throw error;
    return null;
  }
}
