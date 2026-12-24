import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { gridRowRules, pickAdded, rowNameOf, type GridLine } from "#src/connectors/gridRows.js";
import { fieldsOf, type Fields } from "../payload.js";
import { columnName } from "../spreadsheet.js";
import type { WriteContent } from "../writeRoutes.js";
import { isUnwritable, type Unwritable } from "./editValues.js";
import {
  prepared,
  skipPlace,
  type Checked,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import { gridCells, markOf, readSheet, type SheetRow, type WholeSheet } from "./sheetGrid.js";
import {
  cellSpot,
  firstRowOf,
  lookAgain,
  peopleIn,
  rowNumberOf,
  signatureOf,
  summary,
} from "./sheetPlaces.js";
import {
  addSteps,
  COLUMNS_PER_WRITE,
  isExactly,
  linesOf,
  newCells,
  removalSteps,
  type AddRequest,
  type NewRow,
  type Removal,
  type InsertRequest,
} from "./sheetRowPlans.js";
import { readDropdowns } from "./sheetRules.js";
import { cellWrite, isWritten, type SentCell, type SheetValueContext } from "./sheetValues.js";

type AddRows = Extract<EditChange, { action: "add-rows" }>;

const COLUMN_GONE: Unwritable = { reason: "column-changed" };
/** 整行一次写完，太靠后的列平台不收。 */
const TOO_FAR: Unwritable = { reason: "refused" };

export async function prepareSheetRows(
  target: EditTarget,
  change: AddRows,
): Promise<PreparedChange> {
  const sheet = await readSheet(target, change.gridId, change.columns);
  const { added, skipped } = await planNewRows(target, sheet, change, sheet.last);
  return prepared(addSteps(sheet, added), skipped);
}

/** 新的几行每一格要写什么。like 是现有的一行，新的一行还没有下拉选项，按它的来。 */
export async function planNewRows(
  target: EditTarget,
  sheet: WholeSheet,
  { columns, items }: AddRows,
  like: number,
): Promise<{ added: NewRow[]; skipped: SkippedPlace[] }> {
  const { info, map } = sheet;
  const { sources, self } = await peopleIn(
    target,
    items.map(({ values }) => values),
  );
  const lines = linesOf(sheet);
  const context: SheetValueContext = {
    self,
    personAt(row, seen, column) {
      const source = sources.find((one) => String(one.row) === row && one.mark === seen);
      const found = source && gridRowRules.locate(lines, row, seen, new Set(map.lost));
      const index = map.now(column)?.index;
      if (found?.state !== "found" || index === undefined) return null;
      return sheet.body[found.index]!.cells[index] ?? null;
    },
  };
  const dropdownAt = await readDropdowns(target, info, [like]);
  const skipped: SkippedPlace[] = [];
  const added: NewRow[] = [];
  for (const [item, { values }] of items.entries()) {
    const cells: SentCell[] = [];
    let bad: SkippedPlace | null = null;
    for (const [columnId, value] of Object.entries(values)) {
      const column = map.now(columnId);
      const write = column
        ? column.index < COLUMNS_PER_WRITE
          ? cellWrite(value, columnId, undefined, dropdownAt(like, column.index), context)
          : TOO_FAR
        : COLUMN_GONE;
      if (isUnwritable(write)) {
        const name = column?.name ?? columns.find(({ id }) => id === columnId)?.name ?? "";
        const spot = cellSpot(sheet, null, name);
        bad = { item, columnId, spot, ...write };
        break;
      }
      if (write.written) cells.push({ ...write, item });
    }
    const place = newPlace(sheet, item, cells);
    if (bad) skipped.push(bad);
    else if (cells.length > 0) added.push({ cells, place });
    // 一格都没有内容的行加了也认不出来。
    else skipped.push(skipPlace(item, place, "unchanged"));
  }
  return { added, skipped };
}

function newPlace(
  { info: { name: grid }, naming, map }: WholeSheet,
  item: number,
  cells: readonly SentCell[],
): EditStepPlace {
  const shown: string[] = [];
  for (const cell of cells) shown[map.now(cell.column)!.index] = cell.shown;
  const texts = Array.from(shown, (text) => text ?? "");
  return {
    item,
    columnId: null,
    spot: { kind: "row", grid, row: null, name: rowNameOf(texts, naming) },
    place: null,
    before: null,
    after: texts.filter(Boolean).join(" | "),
    restore: null,
    undoable: true,
  };
}

/** 要写的几行排成平台要的样子；有一列已经找不到时不写。 */
function contentOf({ info, map }: WholeSheet, rows: AddRequest["rows"], from: number) {
  const placed = rows.map(({ cells }) =>
    cells.map(({ column, value }) => {
      const index = map.now(column)?.index;
      if (index === undefined) throw new ConnectorError("conflict");
      return { index, value };
    }),
  );
  const width = Math.max(...placed.flat().map(({ index }) => index + 1));
  const values = placed.map((cells) => {
    const row = Array.from({ length: width }, (): unknown => "");
    for (const { index, value } of cells) row[index] = value;
    return row;
  });
  const range = `${info.id}!A${from}:${columnName(width)}${from + rows.length - 1}`;
  return { valueRange: { range, values } };
}

/** 平台写明实际写到了哪一段。 */
function receiptOf({ updates }: Fields, { rows }: AddRequest): string {
  const from = firstRowOf(fieldsOf(updates).updatedRange);
  return rows.map((_, index) => from + index).join(",");
}

export const sheetAddStep: EditOperation<AddRequest> = {
  async ready(target, { grid, columns, rows }): Promise<WriteContent> {
    const sheet = await readSheet(target, grid, columns);
    const from = Math.min(sheet.last + 1, sheet.info.rows - rows.length + 1);
    if (from < 1) throw new ConnectorError("conflict");
    // 不写这一项时，空行不够会盖掉下面的数据。
    const query = { insertDataOption: "INSERT_ROWS" };
    return { query, body: contentOf(sheet, rows, from) };
  },
  receiptOf,
  check: checkNew,
  undo: undoNew,
};

export const sheetInsertStep: EditOperation<InsertRequest> = {
  async ready(target, request): Promise<WriteContent> {
    const sheet = await readSheet(target, request.grid, request.columns);
    const row = gapRow(sheet, request);
    const hasFormula = request.rows.some(({ cells }) =>
      cells.some(({ compare }) => compare === "formula"),
    );
    // 公式里写的是原来的行号。
    if (row === null || (hasFormula && row !== request.row)) throw new ConnectorError("conflict");
    return { body: contentOf(sheet, request.rows, row) };
  },
  receiptOf,
  check: checkNew,
  undo: undoNew,
};

/** 原来的上一行、下一行现在在哪里，就插在哪里；两边都找不到时为 null。 */
export function gapRow(
  { first, body, map }: WholeSheet,
  { row, above, below }: Pick<InsertRequest, "row" | "above" | "below">,
): number | null {
  const rowsLike = (signature: string | null) =>
    signature === null
      ? []
      : body.filter((one) => signatureOf(gridCells(one, map)) === signature).map((one) => one.row);
  const spots = [
    ...(above === null ? [first] : rowsLike(above).map((at) => at + 1)),
    ...rowsLike(below),
  ];
  const [nearest] = spots.toSorted((a, b) => Math.abs(a - row) - Math.abs(b - row));
  return nearest ?? null;
}

type Found = { row: SheetRow } | { state: "as-before" | "unclear" | "gone" };

/** 按回执找新加的行；没有回执，或有人在上面插了行时，按内容找。 */
function findNew(sheet: WholeSheet, { rows }: AddRequest, receipt: string | null): Found[] {
  const { map, body } = sheet;
  const numbers = receipt?.split(",").map(Number);
  const marks = rows.map(({ cells }) => gridRowRules.mark(newCells(cells)));
  return rows.map(({ cells, existing }, index): Found => {
    const at = numbers && body.find(({ row }) => row === numbers[index]);
    if (at && isExactly(at, cells, map)) return { row: at };
    const same = body.filter((row) => isExactly(row, cells, map));
    const wanted = marks.filter((mark) => mark === marks[index]).length;
    const nth = marks.slice(0, index).filter((mark) => mark === marks[index]).length;
    const fresh = same.length - existing;
    // 新的行加在下面，多出来的正好是最后几行。
    if (fresh === wanted) return { row: same.at(nth - wanted)! };
    if (fresh > 0) return { state: "unclear" };
    if (!numbers) return { state: "as-before" };
    return at && touches(at, cells, sheet) ? { row: at } : { state: "gone" };
  });
}

/** 还留着几格写进去的内容，是有人在这一行上改过。 */
const touches = (row: SheetRow, cells: readonly SentCell[], { map }: WholeSheet) =>
  cells.some((cell) => isWritten(cell, row.cells[map.now(cell.column)?.index ?? -1]));

async function checkNew(target: EditTarget, request: AddRequest, step: SentStep): Promise<Checked> {
  const look = async (): Promise<Checked> => {
    const sheet = await readSheet(target, request.grid, request.columns);
    const found = findNew(sheet, request, step.receipt);
    const partly = !step.receipt && new Set(found.map((one) => "row" in one)).size > 1;
    const places = step.places.map(({ item }): EditPlaceNow => {
      const index = request.rows.findIndex((row) => row.item === item);
      const one = found[index]!;
      // 一次请求要么全写进去，要么都没有：只找到几行时说不清。
      if (!("row" in one)) return { state: partly ? "unclear" : one.state };
      const { row } = one;
      const shown = summary(row);
      if (!isExactly(row, request.rows[index]!.cells, sheet.map))
        return { state: "different", shown };
      const place = { kind: "row", gridId: request.grid, rowId: String(row.row) } as const;
      return { state: "as-written", shown, place, mark: markOf(row, sheet.map) };
    });
    const all = found.flatMap((one) => ("row" in one ? [one.row.row] : []));
    return { places, receipt: all.length === found.length ? all.join(",") : step.receipt };
  };
  return lookAgain(
    target,
    request.rows.flatMap(({ cells }) => cells),
    look,
    ({ places }) => places.some(({ state }) => state !== "as-written"),
  );
}

/** 核对没变之后，只删自己加的行。 */
async function undoNew(
  target: EditTarget,
  request: AddRequest,
  step: SentStep,
): Promise<PreparedChange> {
  const sheet = await readSheet(target, request.grid, request.columns);
  const lines = linesOf(sheet);
  const chosen = request.rows.filter((row) => step.places.some(({ item }) => item === row.item));
  const removals: Removal[] = [];
  const skipped: SkippedPlace[] = [];
  for (const [item, place] of step.places.entries()) {
    const wanted = request.rows.find((row) => row.item === place.item)!;
    const at = place.place === null ? null : rowNumberOf(place.place);
    const there = sheet.body.find(({ row }) => row === at);
    const row = addedRow(sheet, lines, wanted, { all: request.rows, chosen, there, place });
    if (row) removals.push({ item, row });
    else {
      const changed = there && touches(there, wanted.cells, sheet);
      skipped.push(skipPlace(item, place, changed ? "changed-by-others" : "gone"));
    }
  }
  const plan = await removalSteps(target, sheet, removals);
  return prepared(plan.steps, [...skipped, ...plan.skipped]);
}

type AddedRow = AddRequest["rows"][number];

/** 自己加的那一行现在在哪里。there 是核对时的行号上现在的那一行，之后有人动过就不算了。 */
function addedRow(
  { body, map }: WholeSheet,
  lines: readonly GridLine[],
  { cells, alike }: AddedRow,
  then: {
    all: AddedRow[];
    chosen: AddedRow[];
    there: SheetRow | undefined;
    place: EditStepPlace & { mark: string | null };
  },
): SheetRow | null {
  const { there } = then;
  const mark = then.place.mark ?? gridRowRules.mark(newCells(cells));
  const same = gridRowRules.alike(lines, mark).map((index) => body[index]!);
  // 整行都是公式时认不出来，只有还在原来的行号上、一个字都没有变才算。
  if (same.length === 0) return there && markOf(there, map) === mark ? there : null;
  const nthIn = (rows: AddedRow[]) => {
    const own = gridRowRules.mark(newCells(cells));
    const alikeRows = rows.filter((row) => gridRowRules.mark(newCells(row.cells)) === own);
    return { nth: alikeRows.findIndex((row) => row.cells === cells), of: alikeRows.length };
  };
  return pickAdded(same, alike, {
    selected: nthIn(then.chosen),
    all: nthIn(then.all),
    isThere: (row) => row === there,
  });
}
