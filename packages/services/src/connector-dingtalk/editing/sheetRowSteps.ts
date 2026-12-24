import { z } from "zod";
import { gridRowRules, slotsBetween } from "../../connectors/gridRows.js";
import type { EditStep, EditStepPlace } from "../../connectors/editingData.js";
import { chunk } from "./plan.js";
import { type EditScope, encodeRequest } from "./scope.js";
import {
  cellAt,
  isBlankCell,
  isBlankRow,
  isSameRow,
  locateIn,
  markOf,
  readNear,
  rowSpot,
  type Sheet,
  type SheetRow,
} from "./sheetGrid.js";
import { type CellWrite, cellWriteSchema, isWritten } from "./sheetValues.js";

/**
 * 在线表格删行，和把删掉的行加回来。平台按行号做，比完到发出之间有人插了行就会做到别的行上，所以每一步
 * 都记着前后两行和总行数，做完看是不是接上了、行数是不是正好差这么多。
 */

/** 删连续的几行。 */
export const SHEET_REMOVE = "sheet.remove";
/** 加几个空行；后面接着 SHEET_FILL 把内容填回去。 */
export const SHEET_INSERT = "sheet.insert";
export const SHEET_FILL = "sheet.fill";

const ROWS_PER_STEP = 100;

const blockSchema = z.object({
  gridId: z.string(),
  columns: z.array(z.object({ id: z.string(), name: z.string() })),
  /** 第一行的行号。 */
  first: z.number(),
  /** 前后各是哪一行；前面是表头，或那一行没有能用来认的内容时为 null。 */
  previous: z.string().nullable(),
  next: z.string().nullable(),
  /** 做之前和做完之后，最后一个有内容的行的行号。 */
  bottom: z.object({ before: z.number(), after: z.number() }),
});
export type RowBlock = z.infer<typeof blockSchema>;

export const removeSchema = blockSchema.extend({
  /** 要删的每一行。 */
  marks: z.array(z.string()),
  /** 每一处在第几行，从 0 数：退回加行时，一行的几格是几处。 */
  places: z.array(z.object({ item: z.number(), row: z.number() })),
});
export type RemoveRequest = z.infer<typeof removeSchema>;

/** 一行的内容，按列排；null 是空格子。 */
export const rowContentSchema = z.array(cellWriteSchema.nullable());
export type RowContent = Array<CellWrite | null>;

export const rebuildSchema = blockSchema.extend({
  /** 每一行是第几处、写什么。 */
  items: z.array(z.number()),
  rows: z.array(rowContentSchema),
  /**
   * 新的行插在这一行合计上面：填内容的时候把公式的范围一起扩大。row 是加好空行以后的行号，alike 是写之前
   * 表里和每一行一样的有几行。把删掉的行加回来时为 null。
   */
  total: z
    .object({
      row: z.number(),
      mark: z.string(),
      alike: z.array(z.object({ above: z.number(), below: z.number() })),
    })
    .nullable(),
});
export type RebuildRequest = z.infer<typeof rebuildSchema>;

/** 空行的摘要。 */
export const BLANK_MARK = gridRowRules.mark({});

/** 最后一个有内容的行；没有数据时是表头的最后一行。 */
const bottomOf = ({ info, first }: Sheet) => Math.max(info.area?.bottom ?? 0, first - 1);

/** 一处要删的行；同一行可以有几处。 */
export interface Removal {
  row: number;
  mark: string;
  place: EditStepPlace;
}

/** 一步只删连续的一段，从后往前删：先删后面的，前面的行号不变。 */
export function removalSteps(sheet: Sheet, removals: readonly Removal[]): EditStep[] {
  const byRow = Map.groupBy(removals, ({ row }) => row);
  const rows = new Map(sheet.body.map((row) => [row.row, row]));
  const removed = new Set<number>();
  const lastRow = () => {
    let row = bottomOf(sheet);
    if (removed.has(row))
      row = sheet.body.findLast((one) => !removed.has(one.row))?.row ?? sheet.first - 1;
    return row - [...removed].filter((one) => one < row).length;
  };
  return runsOf([...byRow.keys()])
    .flatMap((run) => chunk(run, ROWS_PER_STEP))
    .toReversed()
    .map((run) => {
      const first = run[0]!;
      const before = lastRow();
      let following = run.at(-1)! + 1;
      while (removed.has(following)) following++;
      for (const row of run) removed.add(row);
      const groups = run.map((row) => byRow.get(row)!);
      const request: RemoveRequest = {
        gridId: sheet.info.id,
        columns: sheet.columns,
        first,
        previous: first === sheet.first ? null : neighborMark(rows.get(first - 1)),
        next: neighborMark(rows.get(following)),
        bottom: { before, after: lastRow() },
        marks: groups.map(([one]) => one!.mark),
        places: groups.flatMap((group, row) =>
          group.map(({ place }) => ({ item: place.item, row })),
        ),
      };
      return {
        request: encodeRequest(SHEET_REMOVE, request),
        grant: "edit",
        resend: "never",
        places: groups.flat().map(({ place }) => place),
      };
    });
}

/** 删掉自己加的一行；退回做出来的不再给退回。 */
export const addedRemoval = (sheet: Sheet, item: number, row: SheetRow): Removal => ({
  row: row.row,
  mark: markOf(row),
  place: {
    item,
    columnId: null,
    spot: rowSpot(sheet, row),
    place: { kind: "row", gridId: sheet.info.id, rowId: String(row.row) },
    before: shownRow(row),
    after: null,
    restore: null,
    undoable: false,
  },
});

function runsOf(rows: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const row of rows.toSorted((left, right) => left - right)) {
    const last = runs.at(-1);
    if (last?.at(-1) === row - 1) last.push(row);
    else runs.push([row]);
  }
  return runs;
}

/** 只有公式的行认不出来，为 null。 */
function neighborMark(row: SheetRow | undefined): string | null {
  const mark = row ? markOf(row) : BLANK_MARK;
  return isSameRow(mark, row) ? mark : null;
}

/** 要加的一行。 */
export interface AddedRow {
  place: EditStepPlace;
  content: RowContent;
}

/**
 * 从 first 开始加几行，再填上内容。total 是新的行要插在上面的合计；above 是这之前的几步在上面已经加了几行，
 * first 仍是 sheet 里的行号。
 */
export function insertSteps(
  sheet: Sheet,
  first: number,
  added: readonly AddedRow[],
  { total = null, above = 0 }: { total?: SheetRow | null; above?: number } = {},
): EditStep[] {
  const rows = new Map(sheet.body.map((row) => [row.row, row]));
  const bottom = bottomOf(sheet) + above;
  // 原来在最后面的，下面本来就空着，不用先加空行。
  const inserting = first + above <= bottom;
  return chunk(added, ROWS_PER_STEP).flatMap((group, index) => {
    /** 前面几步已经加了几行。 */
    const earlier = index * ROWS_PER_STEP;
    const rowsBefore = added.slice(0, earlier).map(({ content }) => content);
    const before = inserting ? bottom + earlier : bottom;
    const request: RebuildRequest = {
      gridId: sheet.info.id,
      columns: sheet.columns,
      first: first + above + earlier,
      // 前一步加的行现在还没有，说不出它的样子。
      previous: earlier > 0 || first === sheet.first ? null : neighborMark(rows.get(first - 1)),
      next: neighborMark(rows.get(first)),
      bottom: { before, after: inserting ? before + group.length : before },
      items: group.map(({ place }) => place.item),
      rows: group.map(({ content }) => content),
      total: total && {
        row: total.row + earlier + group.length,
        mark: markOf(total),
        alike: group.map(({ content }) => {
          const same = sheet.body.filter((row) => isFilled(content, row));
          const above = same.filter(({ row }) => row < first).length;
          const added = alikeContents(rowsBefore, content).length;
          return { above: above + added, below: same.length - above };
        }),
      },
    };
    const places = group.map(({ place }) => place);
    const fill: EditStep = {
      request: encodeRequest(SHEET_FILL, request),
      grant: "edit",
      resend: "same-result",
      places,
    };
    if (!inserting) return [fill];
    return [
      { request: encodeRequest(SHEET_INSERT, request), grant: "edit", resend: "never", places },
      { ...fill, followsPrevious: true as const },
    ];
  });
}

/** 一起删掉的几行要插回哪几个位置，见 slotsBetween；找不到原来的位置时为 null。 */
export function slotsOf(sheet: Sheet, request: RemoveRequest, pending: ReadonlySet<number>) {
  const { marks, next } = request;
  const origin = originOf(sheet, request);
  if (!origin) return null;
  const rows = new Map(sheet.body.map((row) => [row.row, row]));
  return slotsBetween({
    removed: marks.length,
    start: origin.row,
    fromBelow: !origin.isAbove,
    pending,
    sameAt(row) {
      const now = rows.get(row);
      if (!now) return [];
      return marks.flatMap((mark, index) => (isSameRow(mark, now) ? [index] : []));
    },
    // 后一行没有能用来认的内容时，数到哪里就是哪里。
    isNext: (row) => next !== null && isSameRow(next, rows.get(row)),
  });
}

/** 删掉的行原来在哪里：先看前一行现在的位置，再看后一行的；都认不出来时为 null。 */
function originOf(sheet: Sheet, request: RemoveRequest): { row: number; isAbove: boolean } | null {
  const { first, columns, previous, next } = request;
  if (previous === null && first === sheet.first) return { row: first, isAbove: true };
  const find = (mark: string | null, row: number): number | null => {
    if (mark === null) return null;
    const there = sheet.body.find((one) => one.row === row);
    if (isSameRow(mark, there)) return row;
    const [found] = locateIn(sheet, columns, [{ row, mark, changing: [] }]).found;
    return found?.state === "found" ? found.row.row : null;
  };
  const above = find(previous, first - 1);
  if (above !== null) return { row: above + 1, isAbove: true };
  const below = find(next, first);
  return below === null ? null : { row: below, isAbove: false };
}

export interface BlockNow {
  sheet: Sheet;
  bottom: number;
  at(row: number): SheetRow | undefined;
  /** 记着的那一行现在是不是在这个位置；没有记的算是。 */
  is(mark: string | null, row: number): boolean;
}

/** 从 first 往下 length 行，和前后各一行；last 是还要读到哪一行。 */
export async function readBlock(
  scope: EditScope,
  { gridId, first }: RowBlock,
  length: number,
  last = first + length,
): Promise<BlockNow> {
  const sheet = await readNear(scope, gridId, [Math.max(first - 1, 1), first + length, last]);
  const rows = new Map(sheet.body.map((row) => [row.row, row]));
  return {
    sheet,
    bottom: bottomOf(sheet),
    at: (row) => rows.get(row),
    is: (mark, row) => mark === null || isSameRow(mark, rows.get(row)),
  };
}

/** 这一行正好是要写的内容，没有多出来的。 */
export const isFilled = (content: RowContent, row: SheetRow): boolean =>
  content.every((write, column) => {
    const cell = cellAt(row, column);
    return write ? isWritten(write.expected, cell) : isBlankCell(cell);
  });

/** 要加的几行里内容相同的。 */
export function alikeContents(rows: readonly RowContent[], content: RowContent): RowContent[] {
  const wanted = JSON.stringify(content);
  return rows.filter((row) => JSON.stringify(row) === wanted);
}

export const isBlankAt = (row: SheetRow | undefined): boolean => !row || isBlankRow(row);

/** 给人看的一整行。 */
export const shownRow = ({ cells }: SheetRow): string =>
  cells.flatMap(({ shown }) => shown.trim() || []).join(" | ");
