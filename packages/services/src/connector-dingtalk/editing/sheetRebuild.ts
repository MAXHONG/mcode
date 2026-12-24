import { ConnectorError } from "@mcode/shared";
import type { EditPlaceNow, SkippedPlace } from "../../connectors/editingData.js";
import { extendRanges, pickAdded } from "../../connectors/gridRows.js";
import { notUndoable, prepared, skipPlace } from "./plan.js";
import { defineStep, type EditScope, toApplied } from "./scope.js";
import { OPERATIONS_PER_STEP, rowOperations, sendCells, setCells } from "./sheetCells.js";
import {
  hasColumns,
  locateIn,
  markOf,
  readSheet,
  type Sheet,
  type SheetRow,
  whyMissing,
} from "./sheetGrid.js";
import {
  addedRemoval,
  alikeContents,
  type BlockNow,
  isBlankAt,
  isFilled,
  readBlock,
  rebuildSchema,
  type RebuildRequest,
  type Removal,
  removalSteps,
  type RowContent,
  shownRow,
} from "./sheetRowSteps.js";

/** 在中间加行：先加空行，再把内容填进去。退回删行、把新的行插在合计上面都用它。 */

const isBlank = (now: BlockNow, { first, rows }: RebuildRequest) =>
  rows.every((_, index) => isBlankAt(now.at(first + index)));

/** 前后两行现在在哪里；找不到的为 null。插在合计上面的，后一行是合计。 */
function edgesOf(sheet: Sheet, { first, previous, next, rows, total }: RebuildRequest) {
  const find = (mark: string | null, row: number): number | null => {
    if (mark === null) return null;
    const [one] = locateIn(sheet, sheet.columns, [{ row, mark, changing: [] }]).found;
    return one?.state === "found" ? one.row.row : null;
  };
  const above = previous === null && first === sheet.first ? first - 1 : find(previous, first - 1);
  const below = total ? find(total.mark, total.row) : find(next, first + rows.length);
  // 合计上面原来就空着的几行，留在新的行下面。
  const spacer = total ? total.row - first - rows.length : 0;
  return { above, below, spacer };
}

/** 加好空行以后，别人可能在上面加过、删过行，或改过前一行：按前后两行重新找这一段空行。 */
function gapIn(sheet: Sheet, request: RebuildRequest): { first: number; blanks: number } | null {
  const { above, below, spacer } = edgesOf(sheet, request);
  const isFree = (row: number) => !sheet.body.some((one) => one.row === row);
  let [from, to] = [(above ?? 0) + 1, below ?? 0];
  if (above === null) {
    if (below === null) return null;
    from = below;
    while (from > sheet.first && isFree(from - 1)) from--;
  } else if (below === null) {
    if (!request.total) return null;
    const last = sheet.body.at(-1)?.row ?? above;
    to = from;
    while (to <= last && isFree(to)) to++;
  }
  const isWhole = Array.from({ length: Math.max(to - from, 0) }, (_, at) => from + at).every(
    isFree,
  );
  return isWhole && to >= from ? { first: from, blanks: to - from - spacer } : null;
}

export const sheetInsert = defineStep<RebuildRequest>(rebuildSchema, {
  async apply(scope, request, send) {
    const { gridId, columns, first, previous, next, bottom, rows } = request;
    const now = await readBlock(scope, request, rows.length);
    const same =
      hasColumns(now.sheet, columns) &&
      now.bottom === bottom.before &&
      now.is(previous, first - 1) &&
      now.is(next, first);
    if (!same) throw new ConnectorError("conflict");
    return toApplied(
      await send("sheet", "insert_dimension", {
        nodeId: scope.nodeId,
        sheetId: gridId,
        dimension: "ROWS",
        position: String(first),
        length: rows.length,
      }),
    );
  },
  async check(scope, request, { places, receipt }) {
    let state = insertedNow(await readBlock(scope, request, request.rows.length), request);
    if (state.state === "unclear")
      state = insertedIn(await readSheet(scope, request.gridId), request);
    return { places: places.map(() => state), receipt };
  },
  /** 撤掉加了却没有填成的空行；插在合计上面的新行，填好了的也能删。 */
  async undo(scope, request, step) {
    const now = insertedNow(await readBlock(scope, request, request.rows.length), request);
    if (now.state === "as-before")
      return prepared(
        [],
        step.places.map((place, item) => skipPlace(item, place, "unchanged")),
      );
    const sheet = await readSheet(scope, request.gridId);
    const isLeft = now.state === "as-written";
    const gap =
      isLeft || insertedIn(sheet, request).state !== "as-written" ? null : gapIn(sheet, request);
    const blank = isLeft ? request.first : gap?.first;
    if (blank === undefined && !request.total) return notUndoable(step.places);
    if (!hasColumns(sheet, request.columns))
      return prepared(
        [],
        step.places.map((place, item) => skipPlace(item, place, "column-changed")),
      );
    const skipped: SkippedPlace[] = [];
    const removals: Removal[] = [];
    const chosen = step.places
      .map(({ item }) => request.items.indexOf(item))
      .toSorted((a, b) => a - b);
    for (const [item, place] of step.places.entries()) {
      const index = request.items.indexOf(place.item);
      const found =
        blank === undefined
          ? findFilled(sheet, request, index, chosen)
          : { row: blank + index, cells: [] };
      if (typeof found === "string") skipped.push(skipPlace(item, place, found));
      else removals.push(addedRemoval(sheet, item, found));
    }
    return prepared(removalSteps(sheet, removals), skipped);
  },
});

/** 填好的一行现在在哪里；chosen 是这一次要退的几行。 */
function findFilled(
  sheet: Sheet,
  { first, rows, total }: RebuildRequest,
  index: number,
  chosen: readonly number[],
): SheetRow | "changed-by-others" | "gone" {
  const content = rows[index]!;
  const nthIn = (contents: RowContent[]) => {
    const same = alikeContents(contents, content);
    return { nth: same.indexOf(content), of: same.length };
  };
  const found = pickAdded(
    sheet.body.filter((row) => isFilled(content, row)),
    total!.alike[index]!,
    {
      selected: nthIn(chosen.map((at) => rows[at]!)),
      all: nthIn(rows),
      isThere: ({ row }) => row === first + index,
    },
  );
  return found ?? whyMissing(sheet, first + index);
}

function insertedNow(now: BlockNow, request: RebuildRequest): EditPlaceNow {
  const { columns, first, previous, next, bottom, rows } = request;
  if (!hasColumns(now.sheet, columns) || !now.is(previous, first - 1)) return { state: "unclear" };
  if (now.bottom === bottom.after && isBlank(now, request) && now.is(next, first + rows.length))
    return INSERTED;
  const before = now.bottom === bottom.before && now.is(next, first);
  return { state: before ? "as-before" : "unclear" };
}

const INSERTED = { state: "as-written", shown: "", place: null, mark: null } as const;

/** 位置变过以后，空行加好了没有。 */
function insertedIn(sheet: Sheet, request: RebuildRequest): EditPlaceNow {
  const gap = hasColumns(sheet, request.columns) ? gapIn(sheet, request) : null;
  if (gap && gap.blanks >= request.rows.length) return INSERTED;
  return { state: gap?.blanks === 0 ? "as-before" : "unclear" };
}

export const sheetFill = defineStep<RebuildRequest>(rebuildSchema, {
  async apply(scope, request, send) {
    const { gridId, rows } = request;
    const { sheet, first, total } = await placeToFill(scope, request);
    const width = Math.max(...rows.map(({ length }) => length));
    const area = { top: first, bottom: first + rows.length - 1, left: 0, right: width - 1 };
    const cells = rows.map((row) =>
      Array.from({ length: width }, (_, column) => row[column]?.cell ?? {}),
    );
    const operations = [
      setCells(gridId, area, cells),
      ...totalOperations(sheet, total, first, rows.length),
    ];
    if (operations.length > OPERATIONS_PER_STEP) throw new ConnectorError("conflict");
    return toApplied(await sendCells(scope, send, operations), () => String(first));
  },
  async check(scope, request, { places, receipt }) {
    const { gridId, rows, items } = request;
    const { now, first } = await filledNow(scope, request, receipt);
    return {
      places: places.map(({ item }): EditPlaceNow => {
        const index = items.indexOf(item);
        const row = now.at(first + index);
        if (!row) return { state: "as-before" };
        if (!isFilled(rows[index]!, row)) return { state: "different", shown: shownRow(row) };
        const place = { kind: "row", gridId, rowId: String(row.row) } as const;
        return { state: "as-written", shown: shownRow(row), place, mark: markOf(row) };
      }),
      receipt,
    };
  },
  undo: async (_scope, _request, step) => notUndoable(step.places),
});

/** 内容填到哪里，合计在哪一行；空行已经不在，或分不清的不填。 */
async function placeToFill(scope: EditScope, request: RebuildRequest) {
  const { gridId, columns, first, previous, rows, total } = request;
  const now = await readBlock(scope, request, rows.length, total?.row);
  const same =
    hasColumns(now.sheet, columns) &&
    isBlank(now, request) &&
    now.is(previous, first - 1) &&
    (!total || now.is(total.mark, total.row));
  if (same) return { sheet: now.sheet, first, total: total ? now.at(total.row) : undefined };
  const sheet = await readSheet(scope, gridId);
  const { below } = edgesOf(sheet, request);
  const gap = insertedIn(sheet, request).state === "as-written" ? gapIn(sheet, request) : null;
  // 公式里写着原来的行号。
  const hasFormula = rows.some((row) => row.some((cell) => cell?.expected.how === "formula"));
  if (!gap || (total && below === null) || (hasFormula && gap.first !== first))
    throw new ConnectorError("conflict");
  return { sheet, first: gap.first, total: total && sheet.body.find(({ row }) => row === below) };
}

/** 填好的几行现在在哪里：先看填的时候的位置，不在就按前后两行找。 */
async function filledNow(scope: EditScope, request: RebuildRequest, receipt: string | null) {
  const { rows } = request;
  const first = receipt === null ? request.first : Number(receipt);
  const now = await readBlock(scope, { ...request, first }, rows.length);
  const isFilledFrom = (at: BlockNow["at"], from: number) =>
    rows.every((content, index) => {
      const row = at(from + index);
      return row !== undefined && isFilled(content, row);
    });
  if (isFilledFrom(now.at, first)) return { now, first };
  const sheet = await readSheet(scope, request.gridId);
  const { above, below, spacer } = edgesOf(sheet, request);
  const at = (wanted: number) => sheet.body.find(({ row }) => row === wanted);
  const moved = [above && above + 1, below && below - spacer - rows.length].find(
    (from) => from !== null && isFilledFrom(at, from),
  );
  return moved ? { now: { at }, first: moved } : { now, first };
}

/** 合计里正好加到新的行上面那一行为止的公式，把范围扩到最后一个新行。 */
function totalOperations(
  sheet: Sheet,
  row: SheetRow | null | undefined,
  first: number,
  count: number,
) {
  if (!row) return [];
  const extended = row.cells.flatMap(({ raw, formula }, column) => {
    const text = formula ? extendRanges(raw!, first - 1, first + count - 1) : null;
    return text === null ? [] : [{ column, cell: { type: "text", text } }];
  });
  return rowOperations(sheet.info, row.row, extended);
}
