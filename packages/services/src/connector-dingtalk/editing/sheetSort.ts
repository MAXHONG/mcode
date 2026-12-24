import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type { EditChange, EditPlaceNow, PreparedChange } from "../../connectors/editingData.js";
import { columnIndex, columnLetters, formatArea } from "../csvPage.js";
import { digestOfValue, notUndoable, prepared, skip } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import {
  cellAt,
  type ColumnMap,
  hasColumns,
  mapColumns,
  readSheet,
  type Sheet,
  type SheetCell,
  type SheetRow,
} from "./sheetGrid.js";
import { compareCells } from "./sheetText.js";

/** 在线表格排序：真的调换行，所有人都会看到，退不回来。 */
export const SHEET_SORT = "sheet.sort";

const requestSchema = z.object({
  gridId: z.string(),
  columns: z.array(z.object({ id: z.string(), name: z.string() })),
  /** 数据从哪一行到哪一行，不含表头和最后的合计。 */
  from: z.number(),
  to: z.number(),
  /** 范围里带上表头那一行，并写明它是表头。 */
  hasHeader: z.boolean(),
  by: z.array(z.object({ columnId: z.string(), descending: z.boolean() })),
  /** 排之前的顺序，和不管顺序有哪些行。 */
  order: z.string(),
  content: z.string(),
});
type SortRequest = z.infer<typeof requestSchema>;
type SortKey = SortRequest["by"][number];

type SortChange = Extract<EditChange, { action: "sort" }>;

export async function prepareSort(
  scope: EditScope,
  { gridId, columns: then, by: wanted, afterEdits }: SortChange,
): Promise<PreparedChange> {
  const sheet = await readSheet(scope, gridId);
  const by = keysNow(mapColumns(sheet, then), wanted);
  const { info, columns, first } = sheet;
  const spot = { kind: "grid", grid: info.name } as const;
  const refuse = (
    reason: "column-changed" | "merged-cell" | "read-only" | "formula" | "unchanged",
  ) => prepared([], [skip(0, spot, reason)]);
  if (!by) return refuse("column-changed");
  const rows = sheet.body.slice(0, sheet.body.findLastIndex((row) => !isSummary(row)) + 1);
  if (rows.length < 2 && !afterEdits) return refuse("unchanged");
  const to = rows.at(-1)?.row ?? first;
  // 中间有空行或小计，说明是分成几组的，整张一起排会打乱。
  if (rows.some(isSummary) || (rows.length > 0 && to - first + 1 !== rows.length))
    return refuse("read-only");
  if (info.merges.some(({ top, bottom }) => bottom >= first && top <= to))
    return refuse("merged-cell");
  if (rows.some(pointsElsewhere)) return refuse("formula");
  if (!afterEdits && isOrdered(rows, by) === true) return refuse("unchanged");
  // 表头那一行自己有合并单元格时，平台不让排，就只给数据行。
  const hasHeader =
    first > 1 && !info.merges.some(({ top, bottom }) => top < first && bottom === first - 1);
  const request: SortRequest = {
    gridId,
    columns,
    from: first,
    to,
    hasHeader,
    by,
    ...digestsOf(rows),
  };
  return {
    steps: [
      {
        request: encodeRequest(SHEET_SORT, request),
        grant: "edit",
        resend: "never",
        places: [
          {
            item: 0,
            columnId: null,
            spot,
            place: null,
            before: null,
            after: null,
            restore: null,
            undoable: false,
          },
        ],
      },
    ],
    skipped: [],
    affectsEveryone: true,
  };
}

/** 换成现在的列号；有一列找不到就不排。 */
function keysNow(map: ColumnMap, wanted: readonly SortKey[]): SortKey[] | null {
  const keys = wanted.flatMap(({ columnId, descending }) => {
    const index = map.now(columnId);
    return index === null ? [] : [{ columnId: columnLetters(index), descending }];
  });
  return keys.length === wanted.length ? keys : null;
}

/** “合计”“运营部小计”这样的行，跟着排就乱了。 */
function isSummary({ cells }: SheetRow): boolean {
  const name = cells.find(({ shown }) => shown.trim())?.shown.trim() ?? "";
  return /^.{0,10}(?:合计|总计|小计)[:：]?$/u.test(name);
}

/**
 * 公式用到了别的行，换了顺序就会算错；用到别的工作表也一样，行号会跟着这一行的新位置变。
 * 写死的行号（$）不受影响。
 */
function pointsElsewhere({ row, cells }: SheetRow): boolean {
  return cells.some(
    ({ raw, formula }) =>
      formula &&
      [
        ...raw!
          .replaceAll(/"[^"]*"/gu, "")
          .matchAll(/(!?)(?<![\w$])\$?[A-Z]{1,3}(\d+)(?![\w(])/giu),
      ].some(([, otherSheet, number]) => otherSheet || Number(number) !== row),
  );
}

/** 排序看的是值：公式看算出来的，其余看没有套用格式的。 */
const textOf = ({ shown, raw, formula }: SheetCell) => (formula ? shown : (raw ?? shown));

/** 公式不看：行换了位置，里面的行号也会跟着变。 */
function digestsOf(rows: readonly SheetRow[]) {
  const lines = rows.map(({ cells }) =>
    digestOfValue(cells.map((cell) => (cell.formula ? "=" : textOf(cell)))),
  );
  return { order: digestOfValue(lines), content: digestOfValue(lines.toSorted()) };
}

/**
 * 是不是已经按要求排好：数字和日期能比出来；文字的先后由平台定，只看相同的在不在一起，这时为 null。
 */
function isOrdered(rows: readonly SheetRow[], by: readonly SortKey[]): boolean | null {
  let known = true;
  for (let index = 1; index < rows.length; index++) {
    const order = compareRows(rows[index - 1]!, rows[index]!, by);
    if (order === null) known = false;
    else if (order > 0) return false;
  }
  const [{ columnId }] = by as [SortKey];
  const seen = new Set<string>();
  let last: string | null = null;
  for (const row of rows) {
    const text = textOf(cellAt(row, columnIndex(columnId)));
    if (text !== last && seen.has(text)) return false;
    seen.add(text);
    last = text;
  }
  return known || null;
}

function compareRows(left: SheetRow, right: SheetRow, by: readonly SortKey[]): number | null {
  for (const { columnId, descending } of by) {
    const at = columnIndex(columnId);
    const [a, b] = [cellAt(left, at), cellAt(right, at)];
    const order = textOf(a) === textOf(b) ? 0 : compareCells(a, b);
    if (order === 0) continue;
    return order === null ? null : descending ? -order : order;
  }
  return 0;
}

const rowsIn = ({ body }: Sheet, { from, to }: SortRequest) =>
  body.filter(({ row }) => row >= from && row <= to);

export const sheetSort = defineStep<SortRequest>(requestSchema, {
  async apply(scope, request, send) {
    const { gridId, columns, from, to, hasHeader, by, order } = request;
    const sheet = await readSheet(scope, gridId);
    const same =
      hasColumns(sheet, columns) &&
      sheet.first === from &&
      digestsOf(rowsIn(sheet, request)).order === order;
    if (!same) throw new ConnectorError("conflict");
    const top = hasHeader ? from - 1 : from;
    return toApplied(
      await send("sheet", "sort_range", {
        nodeId: scope.nodeId,
        sheetId: gridId,
        range: formatArea({ top, bottom: to, left: 0, right: columns.length - 1 }),
        hasHeader,
        sortKeys: by.map(({ columnId, descending }) => ({
          column: columnId,
          ascending: !descending,
        })),
      }),
      () => "sorted",
    );
  },
  async check(scope, request, { receipt }) {
    const sheet = await readSheet(scope, request.gridId);
    const rows = rowsIn(sheet, request);
    const now = digestsOf(rows);
    const isKept = hasColumns(sheet, request.columns) && now.content === request.content;
    const isSorted = isOrdered(rows, request.by) !== false;
    const isMoved = now.order !== request.order;
    // 文字的先后比不出来，顺序又没有变：平台说排好了，就是本来就排好的。
    const isDone = isSorted && (isMoved || receipt !== null);
    const state: EditPlaceNow = !isKept
      ? { state: "unclear" }
      : isDone
        ? { state: "as-written", shown: "", place: null, mark: null }
        : isMoved
          ? { state: "different", shown: "" }
          : { state: "as-before" };
    return { places: [state], receipt };
  },
  undo: async (_scope, _request, step) => notUndoable(step.places),
});
