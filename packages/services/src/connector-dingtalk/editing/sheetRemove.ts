import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  PreparedChange,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { prepared, preparedRemoval, skip, skipPlace } from "./plan.js";
import { settledRemoval } from "../../connectors/driverKit.js";
import { defineStep, type EditScope, toApplied } from "./scope.js";
import { rowsOf } from "./sheetCells.js";
import { readCellFacts } from "./sheetFacts.js";
import {
  hasColumns,
  isBlankCell,
  locateIn,
  markOf,
  readSheet,
  rowNumber,
  rowSpot,
  type SheetRow,
  whyMissing,
} from "./sheetGrid.js";
import {
  type AddedRow,
  BLANK_MARK,
  type BlockNow,
  insertSteps,
  readBlock,
  type Removal,
  removalSteps,
  type RemoveRequest,
  removeSchema,
  type RowContent,
  rowContentSchema,
  shownRow,
  slotsOf,
} from "./sheetRowSteps.js";
import { type CellFacts, EMPTY_CELL, holdsFiles, withFormat, writeBack } from "./sheetValues.js";

type RemoveChange = Extract<EditChange, { action: "remove" }>;

export async function prepareRemoveRows(
  scope: EditScope,
  { items }: RemoveChange,
): Promise<PreparedChange> {
  const steps: EditStep[] = [];
  const skipped: SkippedPlace[] = [];
  const wanted = items.map(({ place, seen }, item) => {
    if (place.kind !== "row") throw new ConnectorError("invalid-request");
    return { item, gridId: place.gridId, row: rowNumber(place.rowId), mark: seen, changing: [] };
  });
  for (const [gridId, rows] of Map.groupBy(wanted, (one) => one.gridId)) {
    // 删完要按整张表的行数核对，所以读整张。
    const sheet = await readSheet(scope, gridId);
    const { found } = locateIn(sheet, sheet.columns, rows);
    const everyColumn = sheet.columns.map((_, index) => index);
    const facts = await readCellFacts(scope, gridId, rowsOf(found), everyColumn);
    const removals: Removal[] = [];
    for (const [index, { item, row: then }] of rows.entries()) {
      const one = found[index]!;
      if (one.state !== "found") {
        skipped.push(skip(item, rowSpot(sheet, then), whyMissing(sheet, then)));
        continue;
      }
      const { row } = one;
      const crossing = sheet.info.merges.some(
        ({ top, bottom }) => top !== bottom && row.row >= top && row.row <= bottom,
      );
      if (crossing) {
        skipped.push(skip(item, rowSpot(sheet, row), "merged-cell"));
        continue;
      }
      const content = contentOf(row, (column) => facts(row.row, column));
      removals.push({
        row: row.row,
        mark: markOf(row),
        place: {
          item,
          columnId: null,
          spot: rowSpot(sheet, row),
          place: { kind: "row", gridId, rowId: String(row.row) },
          before: shownRow(row),
          after: null,
          restore: content && JSON.stringify(content),
          undoable: content !== null,
        },
      });
    }
    steps.push(...removalSteps(sheet, removals));
  }
  return preparedRemoval(steps, skipped, LOST_WITH_ROWS);
}

/** 加回来的是新的一行：颜色、行高这些格式，格子上的评论，别的公式对它的引用都没有了。 */
const LOST_WITH_ROWS = ["format", "comments", "references"] as const;

/** 整行都写得回去才给退回；图片、附件写不回去。空格子上的下拉和勾选框也要留着。 */
function contentOf({ cells }: SheetRow, factsOf: (column: number) => CellFacts): RowContent | null {
  const content: RowContent = [];
  for (const [column, cell] of cells.entries()) {
    const facts = factsOf(column);
    const back = isBlankCell(cell) && !facts.checkbox ? EMPTY_CELL : writeBack(cell, facts);
    if (!back || holdsFiles(facts)) return null;
    const { expected, cell: written } = back === EMPTY_CELL ? back : withFormat(back, facts.format);
    const isEmpty = back === EMPTY_CELL && Object.keys(facts.extras).length === 0;
    content.push(isEmpty ? null : { expected, cell: { ...written, ...facts.extras } });
  }
  return content;
}

export const sheetRemove = defineStep<RemoveRequest>(removeSchema, {
  async apply(scope, request, send) {
    const { gridId, columns, first, marks, previous, next, bottom } = request;
    const now = await readBlock(scope, request, marks.length);
    const same =
      hasColumns(now.sheet, columns) &&
      now.bottom === bottom.before &&
      now.is(previous, first - 1) &&
      now.is(next, first + marks.length) &&
      marks.every((mark, index) => now.is(mark, first + index));
    if (!same) throw new ConnectorError("conflict");
    return toApplied(
      await send("sheet", "delete_dimension", {
        nodeId: scope.nodeId,
        sheetId: gridId,
        dimension: "ROWS",
        position: String(first),
        length: marks.length,
      }),
      () => "removed",
    );
  },
  async check(scope, request, { places, receipt }) {
    const { marks } = request;
    const [state] = await settledRemoval(receipt !== null, scope.pause, async () => [
      removedNow(await readBlock(scope, request, marks.length), request),
    ]);
    return { places: places.map(() => state!), receipt };
  },
  /** 在原来的位置加空行，再把内容填回去。 */
  async undo(scope, request, step) {
    const { first, columns } = request;
    const sheet = await readSheet(scope, request.gridId);
    const refuse = (reason: SkippedPlace["reason"]) =>
      prepared(
        [],
        step.places.map((place, item) => skipPlace(item, place, reason)),
      );
    if (!hasColumns(sheet, columns)) return refuse("column-changed");
    const wanted = step.places
      .map((place, item) => {
        const { row } = request.places.find((one) => one.item === place.item)!;
        return { item, place, row };
      })
      .toSorted((left, right) => left.row - right.row);
    const found = slotsOf(sheet, request, new Set(wanted.map(({ row }) => row)));
    if (!found) return refuse("gone");
    const skipped: SkippedPlace[] = [];
    const groups = new Map<number, AddedRow[]>();
    let count = 0;
    for (const { item, place, row } of wanted) {
      const content = place.restore === null ? null : restoreOf(place.restore);
      const slot = found.slots[row]!;
      // 公式里写着行号，换了位置再填回去就会算到别的行上。
      const shifted =
        slot + count !== first + row && content?.some((cell) => cell?.expected.how === "formula");
      // 用户自己已经撤销过，这一行就在原来的地方。
      if (found.back.has(row)) skipped.push(skipPlace(item, place, "unchanged"));
      else if (!content || shifted) skipped.push(skipPlace(item, place, "not-undoable"));
      else {
        count += 1;
        const group = groups.get(slot) ?? [];
        groups.set(slot, group);
        group.push({
          content,
          place: {
            item,
            columnId: null,
            spot: place.spot,
            place: null,
            before: null,
            after: place.before,
            restore: null,
            undoable: false,
          },
        });
      }
    }
    // 从上往下插：上面插好了，下面的行号才和原来的一样。
    let above = 0;
    const steps = [...groups].flatMap(([slot, rows]) => {
      const inserted = insertSteps(sheet, slot, rows, { above });
      above += rows.length;
      return inserted;
    });
    return prepared(steps, skipped);
  },
});

const restoreOf = (restore: string) => rowContentSchema.parse(JSON.parse(restore));

function removedNow(now: BlockNow, request: RemoveRequest): EditPlaceNow {
  const { columns, first, marks, previous, next, bottom } = request;
  if (!hasColumns(now.sheet, columns)) return { state: "unclear" };
  const below = now.is(previous, first - 1);
  const joined = below && now.is(next, first);
  const written = { state: "as-written", shown: "", place: null, mark: null } as const;
  if (joined && now.bottom === bottom.after) return written;
  // 要删的行还在，前一行却变了：有人在上面插了行，删掉的可能是别的行。
  if (below && marks.every((mark, index) => now.is(mark, first + index))) {
    // 后一行和要删的一模一样时，只能看行数。
    const alike = next !== null && joined && now.bottom !== bottom.before;
    return { state: alike ? "unclear" : "as-before" };
  }
  // 行数对不上，是别人同时在别处加了行或删了行，这时要认得出前后两行才算。
  const known = previous !== null && next !== null && next !== BLANK_MARK;
  return joined && known ? written : { state: "unclear" };
}
