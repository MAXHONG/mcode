import { ConnectorError } from "@mcode/shared";
import {
  gridRowRules,
  leadingLines,
  nameColumns,
  type GridCells,
  type GridLine,
} from "#src/connectors/gridRows.js";
import { labelsOf, type FeishuLabels } from "../labels.js";
import { countOf, fieldsOf, listOf, optionalText, platformChanged, textOf } from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { columnName, MAX_COLUMNS, sheetCell } from "../spreadsheet.js";
import { digestOf, type EditTarget } from "./operation.js";

/** 一张工作表的大小、合并和保护。 */
export interface SheetInfo {
  id: string;
  name: string;
  rows: number;
  /** 最多 MAX_COLUMNS 列。 */
  columns: number;
  /** 后面还有列没有读。 */
  tooWide?: true;
  /** 工作表的位置上放着多维表格，接口读不到也写不了；行数、列数都是 0。 */
  embedded?: true;
  merges: Array<{ top: number; bottom: number; left: number; right: number }>;
  locks: SheetLock[];
}

export interface SheetLock {
  id: string;
  /** 行号、列号从 1 开始，两端都含；null 是整张工作表。 */
  area: { along: "ROWS" | "COLUMNS"; from: number; to: number } | null;
}

export interface SheetCell {
  /** 用来比较的写法：公式是原文，日期是天数，@ 人按编号。 */
  text: string;
  formula: boolean;
  shown: string;
  /** 平台原来的值，写回去时用。 */
  value: unknown;
  /** 公式算出来、没有套用显示格式的值；只有给 AI 读的时候才取。 */
  result?: unknown;
  /** 有图片、附件等读不出文字的内容。 */
  unread: boolean;
}

/** 行号从 1 开始；cells 按列排。 */
export interface SheetRow {
  row: number;
  cells: SheetCell[];
}

export interface SheetColumn {
  id: string;
  name: string;
  /** 从 0 开始。 */
  index: number;
}

/** 读到的几行，都是同一个版本上的。 */
export interface SheetRows {
  revision: number;
  rows: SheetRow[];
}

const HEAD_ROWS = 60;
/** 平台一次最多返回 10 MB；按这个数量分段，遇到长文字再减半。 */
const CELLS_PER_REQUEST = 50_000;
const ROWS_PER_REQUEST = 2_000;
/** 再大的表，逐处核对一次要几分钟。 */
const MAX_CELLS = 2_000_000;
/** 一直有人在改时，从头读这么多次还读不出一致的一份就算了。 */
const ATTEMPTS = 3;

export async function readSheetInfos(
  target: EditTarget,
): Promise<{ owner: string | null; sheets: SheetInfo[] }> {
  const data = await target.api.data(
    {
      route: "sheet-meta",
      path: `/sheets/v2/spreadsheets/${target.document}/metainfo`,
      query: { extFields: "protectedRange", user_id_type: "open_id" },
    },
    target.scope,
  );
  const sheets = listOf(data.sheets)
    .map(fieldsOf)
    .toSorted((a, b) => countOf(a.index ?? 0) - countOf(b.index ?? 0))
    .map(readInfo);
  return { owner: optionalText(fieldsOf(data.properties ?? {}).ownerUserID), sheets };
}

export async function readSheetInfo(target: EditTarget, id: string): Promise<SheetInfo> {
  return sheetIn((await readSheetInfos(target)).sheets, id);
}

export function sheetIn(sheets: readonly SheetInfo[], id: string): SheetInfo {
  const info = sheets.find((sheet) => sheet.id === id);
  if (!info) throw new ConnectorError("not-found");
  return info;
}

function readInfo(sheet: Record<string, unknown>): SheetInfo {
  const known = { id: tokenOf(sheet.sheetId), name: textOf(sheet.title) };
  if (sheet.blockInfo)
    return { ...known, rows: 0, columns: 0, merges: [], locks: [], embedded: true };
  const width = countOf(sheet.columnCount);
  return {
    ...known,
    rows: countOf(sheet.rowCount),
    columns: Math.min(width, MAX_COLUMNS),
    ...(width > MAX_COLUMNS ? { tooWide: true as const } : {}),
    merges: listOf(sheet.merges ?? []).map((item) => {
      const { startRowIndex, startColumnIndex, rowCount, columnCount } = fieldsOf(item);
      const [top, left] = [countOf(startRowIndex), countOf(startColumnIndex)];
      return {
        top,
        left,
        bottom: top + countOf(rowCount) - 1,
        right: left + countOf(columnCount) - 1,
      };
    }),
    locks: listOf(sheet.protectedRange ?? []).map((item) => {
      const { protectId, dimension } = fieldsOf(item);
      return { id: tokenOf(protectId), area: dimension ? lockArea(fieldsOf(dimension)) : null };
    }),
  };
}

function lockArea({ majorDimension: along, startIndex, endIndex }: Record<string, unknown>) {
  if (along !== "ROWS" && along !== "COLUMNS") throw platformChanged();
  return { along, from: countOf(startIndex), to: countOf(endIndex) } as const;
}

/** 几段行，两端都含。 */
type Span = readonly [from: number, to: number];

/** 同一个请求里的几段一定是同一个版本；原值和显示的样子要分两次取，对不上就重取。 */
async function readSpans(
  target: EditTarget,
  info: SheetInfo,
  spans: readonly Span[],
  withResults = false,
): Promise<SheetRows> {
  const { brand } = await target.api.account(target.scope);
  const labels = labelsOf(brand);
  const last = columnName(info.columns);
  const ranges = spans.map(([from, to]) => `${info.id}!A${from}:${last}${to}`).join(",");
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const [raw, formatted] = await Promise.all([
      readValues(target, ranges, { valueRenderOption: "Formula" }, spans),
      readValues(target, ranges, FORMATTED, spans),
    ]);
    const computed =
      withResults && raw.spans.flat(2).some(isFormula)
        ? await readValues(target, ranges, { valueRenderOption: "UnformattedValue" }, spans)
        : null;
    if (raw.revision !== formatted.revision) continue;
    if (computed && computed.revision !== raw.revision) continue;
    const rows = spans.flatMap(([from, to], span) =>
      Array.from({ length: to - from + 1 }, (_, offset): SheetRow => {
        const values = raw.spans[span]![offset] ?? [];
        const texts = formatted.spans[span]![offset] ?? [];
        const width = Math.max(values.length, texts.length);
        const cells = Array.from({ length: width }, (__, column) => ({
          ...readCell(values[column], texts[column], labels),
          ...(computed ? { result: computed.spans[span]![offset]?.[column] } : {}),
        }));
        return { row: from + offset, cells };
      }),
    );
    return { revision: raw.revision, rows };
  }
  throw new ConnectorError("conflict");
}

const FORMATTED = {
  valueRenderOption: "FormattedValue",
  dateTimeRenderOption: "FormattedString",
} as const;

async function readValues(
  { api, document, scope }: EditTarget,
  ranges: string,
  render: Record<string, string>,
  spans: readonly Span[],
): Promise<{ revision: number; spans: unknown[][][] }> {
  const path = `/sheets/v2/spreadsheets/${document}/values_batch_get`;
  const query = { ranges, ...render, user_id_type: "open_id" };
  const data = await api.data({ route: "sheet-values", path, query }, scope);
  const answers = listOf(data.valueRanges);
  if (answers.length !== spans.length) throw platformChanged();
  return {
    revision: countOf(data.revision),
    spans: answers.map((item, index) => {
      const { values, majorDimension } = fieldsOf(item);
      const rows = listOf(values ?? []).map((row) => listOf(row ?? []));
      const [from, to] = spans[index]!;
      if ((majorDimension ?? "ROWS") !== "ROWS" || rows.length > to - from + 1)
        throw platformChanged();
      return rows;
    }),
  };
}

function readCell(value: unknown, formatted: unknown, labels: FeishuLabels): SheetCell {
  let unread = false;
  const shown = sheetCell(formatted, labels, () => {
    unread = true;
  });
  return { text: rawText(value), formula: isFormula(value), shown, value, unread };
}

const isFormula = (value: unknown) => typeof value === "string" && value.startsWith("=");

/** 自动变成链接的网址和原来的文字算一样。 */
export function rawText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(Number(value.toPrecision(15)));
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (Array.isArray(value)) return value.map(rawText).join("");
  const { type, text, link, token } = fieldsOf(value);
  if (typeof text !== "string") return `[${digestOf(value)}]`;
  if (type === "mention") return `@${String(token)}`;
  if (type === "url" && typeof link === "string" && link !== text) return `${text} ${link}`;
  return type === undefined || type === "text" || type === "url" ? text : `[${digestOf(value)}]`;
}

/** 表头那一段。 */
export function readTop(target: EditTarget, info: SheetInfo): Promise<SheetRows> {
  return readRows(target, info, []);
}

/** 表头那一段和指定的几行。 */
async function readRows(
  target: EditTarget,
  info: SheetInfo,
  rows: readonly number[],
): Promise<SheetRows> {
  if (info.rows === 0 || info.columns === 0) return { revision: 0, rows: [] };
  return readSpans(target, info, spansOf(info, rows));
}

/** 整张工作表，末尾的空行不要。withResults 时公式那几格另外取算出来的数。 */
export async function readWhole(
  target: EditTarget,
  info: SheetInfo,
  withResults = false,
): Promise<SheetRows> {
  if (info.rows * info.columns > MAX_CELLS) throw new ConnectorError("document-too-large");
  if (info.rows === 0 || info.columns === 0) return { revision: 0, rows: [] };
  let size = Math.max(1, Math.min(ROWS_PER_REQUEST, Math.floor(CELLS_PER_REQUEST / info.columns)));
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const rows: SheetRow[] = [];
    let revision: number | null = null;
    while (rows.length < info.rows) {
      const to = Math.min(info.rows, rows.length + size);
      try {
        const page = await readSpans(target, info, [[rows.length + 1, to]], withResults);
        // 前后几段不是同一个版本，拼起来会串行。
        if (revision !== null && page.revision !== revision) break;
        revision = page.revision;
        rows.push(...page.rows);
      } catch (error) {
        const tooLarge = error instanceof ConnectorError && error.code === "document-too-large";
        if (!tooLarge || size === 1) throw error;
        size = Math.ceil(size / 2);
      }
    }
    if (rows.length < info.rows) continue;
    while (rows.length > 0 && isBlank(rows.at(-1)!)) rows.pop();
    return { revision: revision!, rows };
  }
  throw new ConnectorError("conflict");
}

/** 整张读下来，表头和列都对好。columns 是当时的列；为 null 时就用现在的。 */
export interface WholeSheet extends NamedSheet {
  owner: string | null;
  rows: SheetRow[];
  /** 有内容的数据行。 */
  body: SheetRow[];
  /** 最后一个有内容的行号，一行都没有时为 0。 */
  last: number;
  first: number;
  columns: readonly ThenColumn[];
  map: ColumnMap;
}

export async function readSheet(
  target: EditTarget,
  gridId: string,
  then: readonly ThenColumn[] | null,
): Promise<WholeSheet> {
  const { owner, sheets } = await readSheetInfos(target);
  const info = sheetIn(sheets, gridId);
  const { rows } = await readWhole(target, info);
  const head = headOf(info, rows);
  const body = bodyOf(head, rows);
  const filled = head.columns.filter(
    ({ name, index }) => name || body.some(({ cells }) => cells[index]?.text),
  );
  const columns = then ?? filled.map(({ id, name }) => ({ id, name }));
  const map = mapColumns(head, columns);
  const { first, naming } = head;
  const last = rows.at(-1)?.row ?? 0;
  return { info, naming, owner, rows, body, last, first, columns, map };
}

export function isBlank({ cells }: SheetRow): boolean {
  return cells.every(({ text, shown }) => !text.trim() && !shown.trim());
}

/** 说得出一行在哪里、叫什么。 */
export interface NamedSheet {
  info: SheetInfo;
  naming: SheetHead["naming"];
}

/** 表头在哪里、每一列叫什么；first 是第一行数据的行号。 */
export interface SheetHead {
  columns: SheetColumn[];
  /** 表头上面写了字的行，见 EditGrid.leading。 */
  leading: ReturnType<typeof leadingLines>;
  first: number;
  /** 行名用哪几列，见 gridRows.ts 的 nameColumns。 */
  naming: readonly number[];
}

export function headOf(info: SheetInfo, rows: readonly SheetRow[]): SheetHead {
  const top = rows.filter(({ row }) => row <= HEAD_ROWS);
  const texts = top.map(({ cells }) => cells.map(({ shown }) => shown));
  const merges = info.merges.filter((merge) => merge.top < top.length);
  const { names, body, leading } = gridRowRules.split(texts, merges);
  const columns = names.map((name, index) => ({ id: columnName(index + 1), name, index }));
  const naming = nameColumns(body.map((index) => texts[index]!));
  // 只有表头时，数据从读到的这一段下面开始。
  const first = (body[0] ?? top.length) + 1;
  return { columns, leading: leadingLines(texts, leading), first, naming };
}

/** 有内容的数据行。 */
export function bodyOf({ first }: SheetHead, rows: readonly SheetRow[]): SheetRow[] {
  return rows.filter((row) => row.row >= first && !isBlank(row));
}

export interface ThenColumn {
  id: string;
  name: string;
}

/** 当时的列现在在哪里。有人插了列时列号会变，按表头文字重新对应；对不上的不能写，也不拿来认行。 */
export interface ColumnMap {
  now(then: string): SheetColumn | null;
  /** 现在的一列当时叫什么；当时没有的为 null。 */
  past(index: number): string | null;
  lost: string[];
}

export function mapColumns({ columns }: SheetHead, then: readonly ThenColumn[]): ColumnMap {
  const same = then.every(({ id, name }) =>
    columns.some((column) => column.id === id && column.name === name),
  );
  if (same) {
    return {
      now: (id) =>
        then.some((column) => column.id === id)
          ? (columns.find((column) => column.id === id) ?? null)
          : null,
      past: (index) => columnName(index + 1),
      lost: [],
    };
  }
  const found = new Map(
    then.map((column) => {
      const id = gridRowRules.locateColumn(columns, column);
      return [column.id, columns.find((one) => one.id === id) ?? null];
    }),
  );
  const back = new Map([...found].flatMap(([id, column]) => (column ? [[column.index, id]] : [])));
  return {
    now: (id) => found.get(id) ?? null,
    past: (index) => back.get(index) ?? null,
    lost: [...found].flatMap(([id, column]) => (column ? [] : [id])),
  };
}

/** 一行按当时的列编号写；认行、比较都用它。 */
export function gridCells({ cells }: SheetRow, map: ColumnMap): GridCells {
  const entries = cells.flatMap(({ text, formula }, index) => {
    const id = map.past(index);
    return id && text ? [[id, { text, ...(formula ? { formula: true as const } : {}) }]] : [];
  });
  return Object.fromEntries(entries) as GridCells;
}

export function markOf(row: SheetRow, map: ColumnMap): string {
  return gridRowRules.mark(gridCells(row, map));
}

export interface WantedRow {
  row: number;
  mark: string;
  /** 这一行要改的列，按当时的编号。 */
  changing: readonly string[];
}

export type LocatedRow =
  | { state: "found"; row: SheetRow; moved: boolean }
  | { state: "missing" | "ambiguous" };

export interface LocatedRows extends NamedSheet {
  revision: number;
  map: ColumnMap;
  found: LocatedRow[];
  /** 读到的行：大表里可能只有表头和要找的那几行。 */
  rows: SheetRow[];
}

/** 重新找到这几行。大表先只读表头和原来行号的那几行，有找不到的再读整张。 */
export async function locateRows(
  target: EditTarget,
  info: SheetInfo,
  columns: readonly ThenColumn[],
  wanted: readonly WantedRow[],
): Promise<LocatedRows> {
  if (info.rows * info.columns > CELLS_PER_REQUEST) {
    const rows = wanted.map(({ row }) => row);
    const near = locateIn(info, columns, wanted, await readRows(target, info, rows));
    if (near.found.every((one) => one.state === "found" && !one.moved)) return near;
  }
  return locateIn(info, columns, wanted, await readWhole(target, info));
}

function locateIn(
  info: SheetInfo,
  columns: readonly ThenColumn[],
  wanted: readonly WantedRow[],
  { revision, rows }: SheetRows,
): LocatedRows {
  const head = headOf(info, rows);
  const map = mapColumns(head, columns);
  const body = bodyOf(head, rows);
  const lines: GridLine[] = body.map((row) => ({
    rowId: String(row.row),
    cells: gridCells(row, map),
  }));
  const found = wanted.map(({ row, mark, changing }): LocatedRow => {
    const ignored = new Set([...changing, ...map.lost]);
    const result = gridRowRules.locate(lines, String(row), mark, ignored);
    return result.state === "found" ? { ...result, row: body[result.index]! } : result;
  });
  return { info, naming: head.naming, revision, map, found, rows };
}

/** 按内容找不到当时那一行：原来的位置上还有内容，就是被人改过。 */
export function whyMissing(rows: readonly SheetRow[], row: number): "changed-by-others" | "gone" {
  const there = rows.find((one) => one.row === row);
  return there && !isBlank(there) ? "changed-by-others" : "gone";
}

/** 表头那一段，加上要找的几行；离得近的并成一段，省得一次要几百段。 */
function spansOf(info: SheetInfo, wanted: readonly number[]): Span[] {
  const spans: Array<[number, number]> = [[1, Math.min(HEAD_ROWS, info.rows)]];
  const rows = wanted.filter((row) => row >= 1 && row <= info.rows);
  for (const row of rows.toSorted((a, b) => a - b)) {
    const last = spans.at(-1)!;
    if (row <= last[1] + NEARBY) last[1] = Math.max(last[1], row);
    else spans.push([row, row]);
  }
  return spans;
}

const NEARBY = 20;
