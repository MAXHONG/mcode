import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  PreparedChange,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { pickAdded } from "../../connectors/gridRows.js";
import { columnIndex } from "../csvPage.js";
import { type JsonObject, optionalText } from "../shape.js";
import { chunk, notUndoable, prepared, skipPlace } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import { sendCells, setCells } from "./sheetCells.js";
import {
  cellAt,
  hasColumns,
  isBlankCell,
  isSameRow,
  markOf,
  readNear,
  readSheet,
  type Sheet,
  type SheetRow,
} from "./sheetGrid.js";
import { type NewCell, newCellSchema, type NewRow, planNewRows } from "./sheetNewRows.js";
import { addedRemoval, type Removal, removalSteps, shownRow } from "./sheetRowSteps.js";
import { isCode, isWritten } from "./sheetValues.js";

/**
 * 在线表格加行。平台自己找到最后有内容的一行，加在它下面，不会盖住别人同时加的。这个接口不能指定格式，
 * 所以编号、手机号要再写一次，不然可能被当成数字，丢掉前面的 0。
 */
export const SHEET_APPEND = "sheet.append";
export const SHEET_CODES = "sheet.codes";

const ROWS_PER_STEP = 20;

const requestSchema = z.object({
  gridId: z.string(),
  columns: z.array(z.object({ id: z.string(), name: z.string() })),
  rows: z.array(
    z.object({
      item: z.number(),
      cells: z.array(newCellSchema),
      /** 写之前表里已经有几行一模一样的；没有回执时靠它分清哪些是新加的。 */
      existing: z.number(),
      /** 同上，编号也要一样才算；退回时靠它分清哪一行是自己加的。 */
      alike: z.number(),
    }),
  ),
});
type AppendRequest = z.infer<typeof requestSchema>;

type AddRows = Extract<EditChange, { action: "add-rows" }>;

export async function prepareAddRows(scope: EditScope, change: AddRows): Promise<PreparedChange> {
  const sheet = await readSheet(scope, change.gridId);
  const { added, skipped } = await planNewRows(scope, sheet, change);
  return prepared(appendSteps(sheet, added), skipped);
}

function appendSteps(sheet: Sheet, added: readonly NewRow[]): EditStep[] {
  /** 前面几步加的，到这一步时也已经在表里了。 */
  const earlier: NewCell[][] = [];
  return chunk(added, ROWS_PER_STEP).flatMap((group) => {
    const request: AppendRequest = {
      gridId: sheet.info.id,
      columns: sheet.columns,
      rows: group.map(({ cells, place }) => ({
        item: place.item,
        cells,
        existing: sameRows(sheet, cells).length + alike(earlier, cells).length,
        alike: sameRows(sheet, cells, true).length + alike(earlier, cells).length,
      })),
    };
    earlier.push(...group.map(({ cells }) => cells));
    const places = group.map(({ place }) => place);
    const append: EditStep = {
      request: encodeRequest(SHEET_APPEND, request),
      grant: "edit",
      resend: "never",
      places,
    };
    if (!group.some(({ cells }) => cells.some(({ write }) => isCode(write)))) return [append];
    const codes: EditStep = {
      request: encodeRequest(SHEET_CODES, request),
      grant: "edit",
      resend: "same-result",
      places,
      followsPrevious: true,
    };
    return [append, codes];
  });
}

const alike = (rows: readonly NewCell[][], cells: readonly NewCell[]) => {
  const wanted = JSON.stringify(cells);
  return rows.filter((row) => JSON.stringify(row) === wanted);
};

/** 正好是要写的内容，没有多出来的。编号还没有写第二次时，不看它变成了什么样。 */
function isExactly(row: SheetRow, cells: readonly NewCell[], settled: boolean): boolean {
  const wanted = new Map(cells.map(({ at, write }) => [columnIndex(at), write]));
  return (
    [...wanted].every(([column, write]) => {
      const cell = cellAt(row, column);
      return isWritten(write.expected, cell) || (!settled && isCode(write) && cell.shown !== "");
    }) && row.cells.every((cell, column) => isBlankCell(cell) || wanted.has(column))
  );
}

const sameRows = ({ body }: Sheet, cells: readonly NewCell[], settled = false) =>
  body.filter((row) => isExactly(row, cells, settled));

export const sheetAppend = defineStep<AppendRequest>(requestSchema, {
  async apply(scope, request, send) {
    const { gridId, columns, rows } = request;
    const sheet = await readSheet(scope, gridId);
    const same =
      hasColumns(sheet, columns) &&
      rows.every(({ cells, existing }) => sameRows(sheet, cells).length === existing);
    if (!same) throw new ConnectorError("conflict");
    const values = rows.map(({ cells }) => {
      const texts = new Map(cells.map(({ at, write }) => [columnIndex(at), write.cell.text]));
      return Array.from({ length: columns.length }, (_, column) => texts.get(column) ?? "");
    });
    return toApplied(
      await send("sheet", "append_rows", { nodeId: scope.nodeId, sheetId: gridId, values }),
      firstRowOf,
    );
  },
  check: (scope, request, step) => addedNow(scope, request, step, false),
  /** 只删自己加的、没有人动过的行。 */
  async undo(scope, request, step) {
    const sheet = await readSheet(scope, request.gridId);
    if (!hasColumns(sheet, request.columns))
      return prepared(
        [],
        step.places.map((place, item) => skipPlace(item, place, "column-changed")),
      );
    const skipped: SkippedPlace[] = [];
    const removals: Removal[] = [];
    const chosen = request.rows.filter((row) => step.places.some(({ item }) => item === row.item));
    for (const [item, place] of step.places.entries()) {
      const wanted = request.rows.find((one) => one.item === place.item)!;
      const at = place.place?.kind === "row" ? Number(place.place.rowId) : null;
      const row = addedRow(sheet, wanted, { all: request.rows, chosen, at, mark: place.mark });
      if (row) removals.push(addedRemoval(sheet, item, row));
      else if (place.mark === null && sameRows(sheet, wanted.cells).length <= wanted.existing)
        skipped.push(skipPlace(item, place, "unchanged"));
      else {
        const there = sheet.body.find((one) => one.row === at);
        const changed = there && touches(there, wanted.cells);
        skipped.push(skipPlace(item, place, changed ? "changed-by-others" : "gone"));
      }
    }
    return prepared(removalSteps(sheet, removals), skipped);
  },
});

/** 平台写明加在了哪一段。取不出来也不能抛错：已经发出去了。 */
function firstRowOf(body: JsonObject): string | null {
  const area = optionalText(body, "a1Notation") ?? "";
  return /^(?:.*!)?\$?[A-Z]+\$?(\d+)/u.exec(area)?.[1] ?? null;
}

const rowAt = ({ body }: Sheet, receipt: string | null, index: number) =>
  receipt === null ? undefined : body.find(({ row }) => row === Number(receipt) + index);

type AddedRow = AppendRequest["rows"][number];

/** 自己加的那一行现在在哪里。at、mark 是核对时的行号和样子，之后有人动过就不算了。 */
function addedRow(
  sheet: Sheet,
  wanted: AddedRow,
  then: { all: AddedRow[]; chosen: AddedRow[]; at: number | null; mark: string | null },
): SheetRow | null {
  const isKept = (row: SheetRow) => then.mark === null || isSameRow(then.mark, row);
  const there = sheet.body.find(({ row }) => row === then.at);
  // 编号还没有按文字写第二次就断了的，只有原来的位置上认得。
  if (there && !isExactly(there, wanted.cells, true)) {
    const isHalf =
      then.mark === null ? isExactly(there, wanted.cells, false) : isSameRow(then.mark, there);
    if (isHalf) return there;
  }
  const nthIn = (rows: AddedRow[]) => {
    const same = alike(
      rows.map(({ cells }) => cells),
      wanted.cells,
    );
    return { nth: same.indexOf(wanted.cells), of: same.length };
  };
  const found = pickAdded(
    sameRows(sheet, wanted.cells, true),
    { above: wanted.alike, below: 0 },
    {
      selected: nthIn(then.chosen),
      all: nthIn(then.all),
      isThere: ({ row }) => row === then.at,
    },
  );
  return found && isKept(found) ? found : null;
}

type Added = { row: SheetRow } | { state: "as-before" | "unclear" | "gone" };

/** 按回执找新加的行；没有回执，或有人在上面插了行时，按内容找。 */
function findAdded(
  sheet: Sheet,
  { rows }: AppendRequest,
  receipt: string | null,
  settled: boolean,
): Added[] {
  const there = rows.map((_, index) => rowAt(sheet, receipt, index));
  if (there.every((row, index) => row && isExactly(row, rows[index]!.cells, settled)))
    return there.map((row) => ({ row: row! }));
  const added = rows.map(({ cells, existing }, index): Added => {
    const same = sameRows(sheet, cells, settled);
    const all = rows.map((row) => row.cells);
    const wanted = alike(all, cells).length;
    const fresh = same.length - existing;
    // 新的行加在下面，多出来的正好是最后几行。
    if (fresh === wanted)
      return { row: same.at(alike(all.slice(0, index), cells).length - wanted)! };
    if (fresh > 0) return { state: "unclear" };
    return { state: receipt === null ? "as-before" : "gone" };
  });
  // 一次请求要么全写进去，要么都没有：没有回执又只找到几行时说不清。
  const partly = receipt === null && new Set(added.map((one) => "row" in one)).size > 1;
  return partly ? added.map((one) => ("row" in one ? one : { state: "unclear" })) : added;
}

/** 还留着写进去的内容：有人在这一行上改过，或平台换了写法。 */
const touches = (row: SheetRow, cells: readonly NewCell[]) =>
  cells.some(({ at, write }) => isWritten(write.expected, cellAt(row, columnIndex(at))));

async function addedNow(
  scope: EditScope,
  request: AppendRequest,
  { receipt }: { receipt: string | null },
  settled: boolean,
): Promise<{ places: EditPlaceNow[]; receipt: string | null }> {
  const { gridId, columns, rows } = request;
  const first = Number(receipt);
  // 有回执时先只看那几行，对得上就不用读整张。
  let sheet: Sheet | null =
    receipt === null ? null : await readNear(scope, gridId, [first, first + rows.length - 1]);
  const settledThere =
    sheet !== null &&
    rows.every(({ cells }, index) => {
      const row = rowAt(sheet!, receipt, index);
      return row !== undefined && isExactly(row, cells, settled);
    });
  if (!sheet || !settledThere) sheet = await readSheet(scope, gridId);
  if (!hasColumns(sheet, columns))
    return { places: rows.map(() => ({ state: "unclear" })), receipt };
  const found = findAdded(sheet, request, receipt, settled);
  const places = found.map((one, index): EditPlaceNow => {
    const { cells } = rows[index]!;
    if ("row" in one) {
      const place = { kind: "row", gridId, rowId: String(one.row.row) } as const;
      return { state: "as-written", shown: shownRow(one.row), place, mark: markOf(one.row) };
    }
    const row = rowAt(sheet, receipt, index);
    return one.state === "gone" && row && touches(row, cells)
      ? { state: "different", shown: shownRow(row) }
      : { state: one.state };
  });
  const numbers = found.flatMap((one) => ("row" in one ? [one.row.row] : []));
  const together =
    numbers.length === rows.length && numbers.every((row, index) => row === numbers[0]! + index);
  return { places, receipt: together ? String(numbers[0]) : receipt };
}

/** 把编号、手机号按文字再写一次。加行那一步的回执是第一行的行号。 */
export const sheetCodes = defineStep<AppendRequest>(requestSchema, {
  async apply(scope, request, send, previous) {
    const { gridId, columns, rows } = request;
    const sheet = await readSheet(scope, gridId);
    const found = findAdded(sheet, request, previous, false);
    const all = found.flatMap((one) => ("row" in one ? [one.row.row] : []));
    if (!hasColumns(sheet, columns) || all.length !== rows.length)
      throw new ConnectorError("conflict");
    const operations = rows.flatMap(({ cells }, index) => {
      const codes = new Map(
        cells.flatMap(({ at, write }) => (isCode(write) ? [[columnIndex(at), write.cell]] : [])),
      );
      if (codes.size === 0) return [];
      const [left, right] = [Math.min(...codes.keys()), Math.max(...codes.keys())];
      const area = { top: all[index]!, bottom: all[index]!, left, right };
      // 空对象表示这一格保留原样。
      const line = Array.from({ length: right - left + 1 }, (_, at) => codes.get(left + at) ?? {});
      return [setCells(gridId, area, [line])];
    });
    return toApplied(await sendCells(scope, send, operations), () => String(all[0]));
  },
  async check(scope, request, step) {
    const receipt = step.receipt ?? step.previous;
    const settled = await addedNow(scope, request, { receipt }, true);
    if (settled.places.every(({ state }) => state === "as-written")) return settled;
    // 行在，编号还不是要写的样子：这一步没有写进去。
    const loose = await addedNow(scope, request, { receipt }, false);
    const places = settled.places.map(
      (now, index): EditPlaceNow =>
        now.state !== "as-written" && loose.places[index]!.state === "as-written"
          ? { state: "as-before" }
          : now,
    );
    return { places, receipt };
  },
  undo: async (_scope, _request, step) => notUndoable(step.places),
});
