import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  PreparedChange,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { settledRemoval } from "#src/connectors/driverKit.js";
import { gridRowRules, slotsBetween } from "#src/connectors/gridRows.js";
import {
  prepared,
  preparedRemoval,
  skipPlace,
  type EditOperation,
  type EditTarget,
} from "./operation.js";
import { gridCells, readSheet, whyMissing, type WholeSheet } from "./sheetGrid.js";
import { rowNumber, rowSpot, signatureOf } from "./sheetPlaces.js";
import {
  addSteps,
  removalSteps,
  insertSteps,
  linesOf,
  type Gap,
  type NewRow,
  type Removal,
  type RemoveRequest,
} from "./sheetRowPlans.js";
import { gapRow } from "./sheetRowsStep.js";
import { crossesMerge } from "./sheetRules.js";
import type { SentCell } from "./sheetValues.js";

type Remove = Extract<EditChange, { action: "remove" }>;

export async function prepareSheetRemoval(
  target: EditTarget,
  { items }: Remove,
): Promise<PreparedChange> {
  const [first] = items;
  if (first?.place.kind !== "row") throw new ConnectorError("invalid-request");
  const sheet = await readSheet(target, first.place.gridId, null);
  const { body } = sheet;
  const lines = linesOf(sheet);
  const skipped: SkippedPlace[] = [];
  const removals: Removal[] = [];
  for (const [item, { place, seen }] of items.entries()) {
    if (place.kind !== "row") throw new ConnectorError("invalid-request");
    const found = gridRowRules.locate(lines, place.rowId, seen, new Set());
    if (found.state === "found") removals.push({ item, row: body[found.index]! });
    else {
      const row = rowNumber(place.rowId);
      const spot = rowSpot(sheet, row);
      skipped.push(skipPlace(item, { columnId: null, spot }, whyMissing(body, row)));
    }
  }
  const plan = await removalSteps(target, sheet, removals);
  return preparedRemoval(plan.steps, [...skipped, ...plan.skipped], LOST_WITH_ROWS);
}

/** 加回来的是新的一行：颜色、行高这些格式，格子上的评论，别的公式对它的引用都没有了。 */
const LOST_WITH_ROWS = ["format", "comments", "references"] as const;

const signaturesIn = ({ body, map }: WholeSheet) =>
  body.map((row) => signatureOf(gridCells(row, map)));

export const sheetRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { grid, columns, from, rows }) {
    const sheet = await readSheet(target, grid, columns);
    const { info, body } = sheet;
    const signatures = signaturesIn(sheet);
    /** 这几行连着，而且每一行都没有变。 */
    const isRun = (start: number) =>
      rows.every(
        ({ signature }, offset) =>
          signatures[start + offset] === signature &&
          body[start + offset]!.row === body[start]!.row + offset,
      );
    const original = body.findIndex(({ row }) => row === from);
    const starts = original >= 0 && isRun(original) ? [original] : indexesOf(signatures, isRun);
    if (starts.length !== 1) throw new ConnectorError("conflict");
    const startIndex = body[starts[0]!]!.row;
    const endIndex = startIndex + rows.length - 1;
    if (crossesMerge(info, startIndex, endIndex)) throw new ConnectorError("conflict");
    const dimension = { sheetId: info.id, majorDimension: "ROWS", startIndex, endIndex };
    return { body: { dimension } };
  },

  /** 平台说删了。它不说删的是哪一行，所以只用来区分“没有做”和“删成了别的行”。 */
  receiptOf: () => "removed",

  /** 平台只收行号：发出之前有人插了一行就会删错。所以既看该删的没了，也看上下的都还在。 */
  async check(target, { grid, columns, rows, before, after }, { places, receipt }) {
    const removed = rows.map(({ signature }) => signature);
    const look = async (): Promise<EditPlaceNow> => {
      const now = signaturesIn(await readSheet(target, grid, columns));
      const more = rows.map(({ signature, left }) => countOf(now, signature) - left);
      if (more.every((count) => count <= 0) && isIntact([...before, ...after], now))
        return { state: "as-written", shown: "", place: null, mark: null };
      const all = [...before, ...removed, ...after];
      // 少掉的是旁边的一行、又正好有人插了一行时，行数对得上，所以上下的每一行都要还在。
      const isThere =
        removed.every((signature, index) => more[index] === countOf(removed, signature)) &&
        isIntact(all, now) &&
        all.every((signature) => now.includes(signature));
      return { state: isThere ? "as-before" : "unclear" };
    };
    const [now] = await settledRemoval(receipt !== null, target.wait, async () => [await look()]);
    return { places: places.map(() => now!), receipt };
  },

  async undo(target, request, step) {
    const { grid, columns, from, rows, before, after } = request;
    const sheet = await readSheet(target, grid, columns);
    const now = signaturesIn(sheet);
    const skipped: SkippedPlace[] = [];
    const wanted = step.places
      .map((place, item) => ({ item, place, index: indexOfItem(rows, place.item) }))
      .toSorted((left, right) => left.index - right.index);
    const pending = new Set(wanted.map(({ index }) => index));
    const gap = { row: from, above: before.at(-1) ?? null, below: after[0] ?? null };
    const found = slotsIn(sheet, now, request, gap, pending);
    const groups = new Map<number, NewRow[]>();
    let count = 0;
    for (const { item, place, index } of wanted) {
      // 用户自己已经撤销过，这一行就在原来的地方。
      if (found?.back.has(index)) {
        skipped.push(skipPlace(item, place, "unchanged"));
        continue;
      }
      const cells = place.restore === null ? null : (JSON.parse(place.restore) as SentCell[]);
      const hasFormula = cells?.some(({ compare }) => compare === "formula");
      const slot = found?.slots[index];
      // 公式里写的是原来的行号，插到别的行上就算错了。
      if (!cells || slot === undefined || (hasFormula && slot + count !== from + index)) {
        skipped.push(skipPlace(item, place, "not-undoable"));
        continue;
      }
      count += 1;
      const group = groups.get(slot) ?? [];
      groups.set(slot, group);
      group.push({
        cells: cells.map((cell) => ({ ...cell, item })),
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
    // 从上往下插：上面插好了，下面的行号才和原来的一样。
    let inserted = 0;
    const steps = [...groups].flatMap(([slot, added]) => {
      const signatureAt = (row: number) => now[sheet.body.findIndex((one) => one.row === row)];
      const at: Gap = {
        row: slot + inserted,
        above: (slot === found?.slots[0] ? null : signatureAt(slot - 1)) ?? gap.above,
        below: signatureAt(slot) ?? gap.below,
      };
      inserted += added.length;
      return slot > sheet.last ? addSteps(sheet, added) : insertSteps(sheet, added, at, () => null);
    });
    return prepared(steps, skipped);
  },
};

const indexOfItem = (rows: RemoveRequest["rows"], item: number) =>
  rows.findIndex((one) => one.item === item);

/** 每一行要插回哪里，见 slotsBetween；上下两行都找不到时为 null。 */
function slotsIn(
  sheet: WholeSheet,
  now: readonly string[],
  { rows }: RemoveRequest,
  gap: Gap,
  pending: ReadonlySet<number>,
) {
  const above = gapRow(sheet, { ...gap, below: null });
  const start = above ?? gapRow(sheet, { ...gap, above: "" });
  if (start === null) return null;
  const signatures = new Map(sheet.body.map(({ row }, index) => [row, now[index]!]));
  return slotsBetween({
    removed: rows.length,
    start,
    fromBelow: above === null,
    pending,
    sameAt(row) {
      const signature = signatures.get(row);
      return rows.flatMap((one, index) => (one.signature === signature ? [index] : []));
    },
    isNext: (row) => signatures.get(row) === (gap.below ?? undefined),
  });
}

const countOf = (signatures: readonly string[], wanted: string) =>
  signatures.filter((one) => one === wanted).length;

const indexesOf = (signatures: readonly string[], test: (index: number) => boolean) =>
  signatures.flatMap((_, index) => (test(index) ? [index] : []));

/**
 * 这些行都还在，顺序也没有变。只拿整张表里唯一的行当参照：两个参照之间剩下的行比当时少，就是多删了；
 * 一样多只是有人改过中间的几格，多了是有人插过行，都不要紧。
 */
function isIntact(then: readonly string[], now: readonly string[]): boolean {
  const lastAt = new Map(now.map((signature, index) => [signature, index]));
  const anchors = then.flatMap((signature, index) => {
    const at = now.indexOf(signature);
    return at >= 0 && lastAt.get(signature) === at ? [{ before: index, now: at }] : [];
  });
  let last = { before: -1, now: -1 };
  for (const anchor of [...anchors, { before: then.length, now: now.length }]) {
    if (anchor.now - last.now < anchor.before - last.before) return false;
    last = anchor;
  }
  return true;
}
