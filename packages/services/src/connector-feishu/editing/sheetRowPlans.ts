import type { EditStep, EditStepPlace, SkippedPlace } from "#src/connectors/editingData.js";
import {
  gridRowRules,
  type AlikeRows,
  type GridCells,
  type GridLine,
} from "#src/connectors/gridRows.js";
import { chunks, skipPlace, stepOf, type EditTarget } from "./operation.js";
import { formatStep, type WrittenRow } from "./sheetFormatStep.js";
import {
  gridCells,
  type ColumnMap,
  type SheetRow,
  type ThenColumn,
  type WholeSheet,
} from "./sheetGrid.js";
import { rowSpot, rowSteps, signatureOf, summary } from "./sheetPlaces.js";
import { crossesMerge, lockedCells, readDropdowns, type DropdownAt } from "./sheetRules.js";
import { formatOf, isWritten, restoreOf, type SentCell } from "./sheetValues.js";

export interface AddRequest {
  grid: string;
  columns: readonly ThenColumn[];
  rows: Array<{
    item: number;
    cells: SentCell[];
    /** 写之前表里已经有几行一模一样的；没有回执时靠它分清哪些是新加的。 */
    existing: number;
    /** 同上，按摘要比，公式只看是不是公式；退回时靠它分清哪一行是自己加的。 */
    alike: AlikeRows;
  }>;
}

/** 插在中间：把删掉的几行插回去，或把新的行插在合计上面。 */
export interface InsertRequest extends AddRequest {
  /** 当时要插的行号；上下的行挪动过时，按上一行、下一行的摘要重新找位置。 */
  row: number;
  above: string | null;
  below: string | null;
}

export interface RemoveRequest {
  grid: string;
  columns: readonly ThenColumn[];
  /** 当时的第一行；几行是连着的。 */
  from: number;
  /** left 是删掉之后，整张表里应该还剩几行一模一样的。 */
  rows: Array<{ item: number; signature: string; left: number }>;
  /** 上面、下面离得最近的几行，删完应该都还在。 */
  before: string[];
  after: string[];
}

export interface NewRow {
  cells: SentCell[];
  place: EditStepPlace;
}

/** 这一行正好是要写的内容，没有多出来的。 */
export function isExactly(row: SheetRow, cells: readonly SentCell[], map: ColumnMap): boolean {
  const wanted = new Map(cells.map((cell) => [map.now(cell.column)?.index, cell]));
  return (
    !wanted.has(undefined) &&
    [...wanted].every(([index, cell]) => isWritten(cell, row.cells[index!])) &&
    row.cells.every(({ text }, index) => !text || wanted.has(index))
  );
}

/** 平台一次最多写这么多列。 */
export const COLUMNS_PER_WRITE = 100;

/** 加在最后有内容的那一行下面。 */
export function addSteps(sheet: WholeSheet, rows: readonly NewRow[]): EditStep[] {
  return requestsFor(sheet, rows, sheet.last + 1, roomBelow(sheet)).flatMap(({ request, places }) =>
    joined([stepOf("rows-add", request, places), formatNew(request, places)]),
  );
}

/**
 * 平台从给的范围往下找第一个空行，范围不能比数据小，也不能超出工作表。下面没有空行了，就从有内容的
 * 行开始找，这几行第一列都要有内容，不然会插到它们中间。
 */
function roomBelow({ info, rows, last }: WholeSheet): number {
  if (info.rows > last) return info.rows - last;
  const gap = rows.findLastIndex(({ cells }) => !cells[0]?.text);
  return Math.max(1, rows.length - 1 - gap);
}

export interface Gap {
  row: number;
  above: string | null;
  below: string | null;
}

/**
 * 插在中间；下面剩的行数不够时分几步，后一步接着前一步的下面。then 给出每一步插完之后、设格式之前还要做的，
 * row 是下一步要插的行号。
 */
export function insertSteps(
  sheet: WholeSheet,
  rows: readonly NewRow[],
  gap: Gap,
  then: (request: AddRequest, places: readonly EditStepPlace[], row: number) => EditStep | null,
): EditStep[] {
  const steps = requestsFor(sheet, rows, gap.row, sheet.info.rows - gap.row + 1);
  let { row, above } = gap;
  return steps.flatMap(({ request, places, signature }) => {
    const insert: InsertRequest = { ...request, row, above, below: gap.below };
    row += request.rows.length;
    above = signature;
    return joined([
      stepOf("rows-insert", insert, places),
      then(request, places, row),
      formatNew(request, places),
    ]);
  });
}

/** 一串步骤：后面的都接着第一步。 */
function joined([first, ...others]: [EditStep, ...Array<EditStep | null>]): EditStep[] {
  const followers = others.filter((step) => step !== null);
  return [first, ...followers.map((step) => ({ ...step, followsPrevious: true as const }))];
}

function requestsFor(
  { info, columns, body, map }: WholeSheet,
  rows: readonly NewRow[],
  from: number,
  room: number,
) {
  const lines = linesOf({ body, map });
  /** 前面几步加的，到这一步时也已经在表里了。 */
  const earlier = new Map<string, number>();
  return rowSteps(rows, room).map((part) => {
    const marks = part.map(({ cells }) => gridRowRules.mark(newCells(cells)));
    const request: AddRequest = {
      grid: info.id,
      columns,
      rows: part.map(({ cells, place }, index) => {
        const mark = marks[index]!;
        const added = earlier.get(mark) ?? 0;
        const same = gridRowRules.alike(lines, mark);
        const above = same.filter((at) => body[at]!.row < from).length;
        return {
          item: place.item,
          cells,
          existing: body.filter((row) => isExactly(row, cells, map)).length + added,
          alike: { above: above + added, below: same.length - above },
        };
      }),
    };
    for (const mark of marks) earlier.set(mark, (earlier.get(mark) ?? 0) + 1);
    const places = part.map(({ place }) => place);
    return { request, places, signature: signatureOf(newCells(part.at(-1)!.cells)) };
  });
}

/** 每一行按当时的列排好，用来认行。 */
export const linesOf = ({ body, map }: Pick<WholeSheet, "body" | "map">): GridLine[] =>
  body.map((row) => ({ rowId: String(row.row), cells: gridCells(row, map) }));

/** 新的几行写完之后是什么样；行号要等写进去才知道。 */
export const writtenRows = ({ rows }: AddRequest): WrittenRow[] =>
  rows.map(({ cells }) => ({ row: null, mark: gridRowRules.mark(newCells(cells)), cells }));

const formatNew = (request: AddRequest, places: readonly EditStepPlace[]) =>
  formatStep({ grid: request.grid, columns: request.columns, rows: writtenRows(request) }, places);

/** 新的一行写完之后是什么样。 */
export function newCells(cells: readonly SentCell[]): GridCells {
  return Object.fromEntries(
    cells.map(({ column, written: text, compare }) => [
      column,
      compare === "formula" ? { text, formula: true as const } : { text },
    ]),
  );
}

export interface Removal {
  item: number;
  row: SheetRow;
}

const NEIGHBOURS = 40;
const ROWS_PER_STEP = 100;

/** 只能按行号删，所以一步只删连着的几行，从下往上删，上面的行号不会变。 */
export async function removalSteps(
  target: EditTarget,
  sheet: WholeSheet,
  removals: readonly Removal[],
): Promise<{ steps: EditStep[]; skipped: SkippedPlace[] }> {
  const { info, body, map } = sheet;
  const locked = await lockedCells(target, info, sheet.owner);
  const skipped: SkippedPlace[] = [];
  const kept: Removal[] = [];
  for (const { item, row } of removals) {
    const at = row.row;
    if (kept.some((other) => other.row.row === at)) {
      // 同一行只删一次，不然会删到补上来的那一行。
      skipped.push(skipPlace(item, { columnId: null, spot: rowSpot(sheet, row) }, "unchanged"));
      continue;
    }
    const merged = crossesMerge(info, at, at);
    if (merged || Array.from({ length: info.columns }).some((_, column) => locked(at, column))) {
      const place = { columnId: null, spot: rowSpot(sheet, row) };
      skipped.push(skipPlace(item, place, merged ? "merged-cell" : "locked"));
    } else kept.push({ item, row });
  }
  const dropdownAt = await readDropdowns(
    target,
    info,
    kept.map(({ row }) => row.row),
  );
  const signatures = new Map(body.map((row) => [row.row, signatureOf(gridCells(row, map))]));
  const gone = new Set(kept.map(({ row }) => row.row));
  const staying = body.filter(({ row }) => !gone.has(row)).map(({ row }) => row);
  const counts = new Map<string, number>();
  for (const signature of signatures.values())
    counts.set(signature, (counts.get(signature) ?? 0) + 1);
  const steps = segmentsOf(kept).map((part) => {
    const from = part[0]!.row.row;
    const marks = part.map(({ row }) => signatures.get(row.row)!);
    for (const mark of marks) counts.set(mark, counts.get(mark)! - 1);
    const request: RemoveRequest = {
      grid: info.id,
      columns: sheet.columns,
      from,
      rows: part.map(({ item }, index) => {
        return { item, signature: marks[index]!, left: counts.get(marks[index]!)! };
      }),
      before: staying
        .filter((row) => row < from)
        .slice(-NEIGHBOURS)
        .map((row) => signatures.get(row)!),
      after: staying
        .filter((row) => row > from)
        .slice(0, NEIGHBOURS)
        .map((row) => signatures.get(row)!),
    };
    const places = part.map(({ item, row }) => removedPlace(sheet, item, row, dropdownAt));
    return stepOf("rows-remove", request, places);
  });
  return { steps, skipped };
}

/** 连着的几行为一段，下面的段在前。 */
function segmentsOf(removals: readonly Removal[]): Removal[][] {
  const segments: Removal[][] = [];
  for (const removal of removals.toSorted((a, b) => a.row.row - b.row.row)) {
    const last = segments.at(-1);
    if (last && last.at(-1)!.row.row + 1 === removal.row.row) last.push(removal);
    else segments.push([removal]);
  }
  return segments.flatMap((segment) => chunks(segment, ROWS_PER_STEP)).toReversed();
}

function removedPlace(
  sheet: WholeSheet,
  item: number,
  row: SheetRow,
  dropdownAt: DropdownAt,
): EditStepPlace {
  const { info, map } = sheet;
  const cells = row.cells.flatMap((cell, index) => {
    const column = map.past(index);
    if (!column || !cell.text) return [];
    const restore = restoreOf(column, cell, dropdownAt(row.row, index));
    const format = formatOf(cell);
    return [restore && { ...restore, ...(format ? { format } : {}) }];
  });
  const isTooWide = row.cells.slice(COLUMNS_PER_WRITE).some(({ text }) => text);
  const undoable = !cells.includes(null) && !isTooWide;
  return {
    item,
    columnId: null,
    spot: rowSpot(sheet, row),
    place: { kind: "row", gridId: info.id, rowId: String(row.row) },
    before: summary(row),
    after: null,
    restore: undoable ? JSON.stringify(cells) : null,
    undoable,
  };
}
