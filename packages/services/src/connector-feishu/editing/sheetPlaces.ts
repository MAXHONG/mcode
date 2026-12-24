import { ConnectorError, type EditSpot } from "@mcode/shared";
import type { EditStepPlace, EditValue } from "#src/connectors/editingData.js";
import { rowNameOf, type GridCells } from "#src/connectors/gridRows.js";
import { platformChanged, textOf } from "../payload.js";
import { digestOf, type EditTarget } from "./operation.js";
import type { NamedSheet, SheetRow } from "./sheetGrid.js";
import { isMention, type CellWrite, type SentCell, type SheetValueContext } from "./sheetValues.js";
import { readPeople } from "./tableValues.js";

/** 在线表格的 rowId 就是行号。 */
export function rowNumber(rowId: string): number {
  if (!/^[1-9]\d{0,6}$/u.test(rowId)) throw new ConnectorError("invalid-request");
  return Number(rowId);
}

export function rowNumberOf(place: EditStepPlace["place"]): number {
  if (place?.kind !== "row" && place?.kind !== "cell") throw new ConnectorError("invalid-request");
  return rowNumber(place.rowId);
}

export const nameOf = ({ cells }: SheetRow, naming: NamedSheet["naming"]) =>
  rowNameOf(
    cells.map(({ shown }) => shown),
    naming,
  );

/** 找不到那一行时只给当时的行号，还没有加进去的行没有行号。 */
type RowHint = SheetRow | number | null;

const whereIs = ({ info: { name: grid }, naming }: NamedSheet, row: RowHint) =>
  typeof row === "object" && row
    ? { grid, row: row.row, name: nameOf(row, naming) }
    : { grid, row, name: "" };

export function rowSpot(sheet: NamedSheet, row: RowHint): EditSpot {
  return { kind: "row", ...whereIs(sheet, row) };
}

export function cellSpot(sheet: NamedSheet, row: RowHint, column: string): EditSpot {
  return { kind: "cell", ...whereIs(sheet, row), column: column || null };
}

/** 整行写成一行字。 */
export const summary = ({ cells }: SheetRow) =>
  cells.flatMap(({ shown }) => shown.trim() || []).join(" | ");

/** 一行的摘要，比 GridRow.mark 短；公式里的行号会跟着插行、删行变，所以只记哪几格是公式。 */
export function signatureOf(cells: GridCells): string {
  const plain = Object.entries(cells).map(([id, { text, formula }]) => [id, formula ? null : text]);
  return digestOf(Object.fromEntries(plain));
}

/** 照抄哪几行的人，要不要填本人。 */
export async function peopleIn(
  target: EditTarget,
  rows: ReadonlyArray<Readonly<Record<string, EditValue>>>,
): Promise<{ sources: Array<{ row: number; mark: string }>; self: SheetValueContext["self"] }> {
  const { self } = await readPeople(target, rows);
  const sources = rows.flatMap((values) =>
    Object.values(values).flatMap((value) =>
      value.kind === "people" && value.from !== "me"
        ? [{ row: rowNumber(value.from.rowId), mark: value.from.seen }]
        : [],
    ),
  );
  return { sources, self };
}

/** 这一处当时写的是哪几格：位置会变，要按 item 和列找；新加的行没有列，是整行。 */
export function sentAt<R extends { cells: readonly SentCell[] }>(
  rows: readonly R[],
  { item, columnId }: Pick<EditStepPlace, "item" | "columnId">,
): { row: R; index: number; writes: [SentCell, ...SentCell[]] } {
  for (const [index, row] of rows.entries()) {
    const [first, ...others] = row.cells.filter(
      (cell) => cell.item === item && (columnId === null || cell.column === columnId),
    );
    if (first) return { row, index, writes: [first, ...others] };
  }
  throw new ConnectorError("invalid-request");
}

/** 平台返回的 “工作表!B5:C5” 从哪一行开始。 */
export function firstRowOf(range: unknown): number {
  const [, row] = /![A-Z]+(\d+)/u.exec(textOf(range)) ?? [];
  if (!row) throw platformChanged();
  return Number(row);
}

const MENTIONS_WAIT_MS = 1_000;
const MENTIONS_LOOKS = 3;

/** 平台收到 @ 人之后过一会儿才写进去：看着还没写的，隔一会儿再看。 */
export async function lookAgain<T>(
  { wait }: EditTarget,
  writes: readonly CellWrite[],
  look: () => Promise<T>,
  pending: (found: T) => boolean,
): Promise<T> {
  let found = await look();
  if (!writes.some(isMention)) return found;
  for (let times = 1; times < MENTIONS_LOOKS && pending(found); times++) {
    await wait(MENTIONS_WAIT_MS);
    found = await look();
  }
  return found;
}

const ROWS_PER_STEP = 100;
/** 平台一次最多收 50 个 @ 人。 */
const MENTIONS_PER_STEP = 50;

/** 分成几步：有一处不是原样整步都不发，所以每步不多。 */
export function rowSteps<T extends { cells: readonly CellWrite[] }>(
  rows: readonly T[],
  limit = ROWS_PER_STEP,
): T[][] {
  const steps: T[][] = [];
  let mentions = Infinity;
  for (const row of rows) {
    const more = row.cells.filter(isMention).length;
    const last = steps.at(-1);
    if (
      last &&
      last.length < Math.min(limit, ROWS_PER_STEP) &&
      mentions + more <= MENTIONS_PER_STEP
    ) {
      last.push(row);
      mentions += more;
    } else {
      steps.push([row]);
      mentions = more;
    }
  }
  return steps;
}
