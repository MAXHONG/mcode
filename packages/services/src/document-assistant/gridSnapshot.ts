import { type EditTest, LibraryError, libraryErrorCode, parseLibraryDate } from "@mcode/shared";
import type { EditColumn, EditGap, EditGrid, GridRow } from "#src/connectors/editingData.js";
import type { LibraryTableFilter } from "#src/library/catalog.js";
import { runTableQuery } from "#src/library/tableQuery.js";
import type { ParsedTable } from "#src/library-parse/contract.js";
import type { PlaceMark } from "./documentStore.js";
import { plainRef } from "./labels.js";
import { clipText, quoteNames } from "./resultText.js";
import type { TableTotals, TotalsWanted } from "./tableTotals.js";
import { ToolInputError } from "./toolInput.js";

export interface GridColumn extends EditColumn {
  /** 给人和模型看的列名。没有表头或重名时带上列的编号，这样一个名字只对应一列。 */
  label: string;
}

export interface LabeledRow {
  label: string;
  row: GridRow;
}

/** 读到的一张表。 */
export interface GridSnapshot {
  grid: EditGrid;
  columns: GridColumn[];
  rows: LabeledRow[];
  /** 按条件找行时交给资料库的统计用，和问答数出来的一样。anchor 是 rows 的下标。 */
  table: ParsedTable;
  /** 平台给出来的行都取到了，知道最后一行在哪里。 */
  complete: boolean;
  /** 行取完了，还是有看不到或没有查清的。 */
  gap: EditGap | null;
}

/** 有几行、合计多少，能不能当成整张表的。 */
export const isWholeCount = ({ complete, gap }: Pick<GridSnapshot, "complete" | "gap">): boolean =>
  complete && gap !== "hidden-records";

export interface GridCondition {
  column: string;
  test: EditTest;
  values: string[];
}

interface GridMatches extends TableTotals {
  conditions: GridCondition[];
  rows: LabeledRow[];
  unrecognized: number;
  blank: number;
  /** 合计行、空行不算在内。 */
  scanned: number;
}

function labelColumns(columns: readonly EditColumn[]): GridColumn[] {
  const names = columns.map(({ name }) => plainName(name));
  return columns.map((column, index) => {
    const name = names[index]!;
    const isUnique = name !== "" && names.filter((other) => other === name).length === 1;
    return { ...column, label: isUnique ? name : `${name || "无表头"}（${column.id} 列）` };
  });
}

const plainName = (name: string) => name.replace(/\s+/gu, " ").trim();

export function toSnapshot(
  grid: EditGrid,
  rows: LabeledRow[],
  { complete, gap }: Pick<GridSnapshot, "complete" | "gap">,
): GridSnapshot {
  const columns = labelColumns(grid.columns);
  return {
    grid,
    columns,
    rows,
    complete,
    gap,
    table: {
      name: grid.name,
      headingPath: [],
      columns: columns.map(({ label }) => label),
      rows: rows.map(({ row }, index) => {
        const raw = columns.flatMap(({ id }, column) => {
          const value = row.cells[id]?.raw;
          return value === undefined ? [] : [[column, value] as const];
        });
        return {
          anchor: String(index),
          cells: columns.map(({ id }) => row.cells[id]?.shown ?? ""),
          ...(row.hidden ? { hidden: true } : {}),
          ...(raw.length > 0 ? { raw: Object.fromEntries(raw) } : {}),
        };
      }),
      truncated: !complete,
    },
  };
}

/** 要改的是哪一张表，和读到时的全部列。 */
export const targetOf = ({ grid, columns }: Pick<GridSnapshot, "grid" | "columns">) => ({
  gridId: grid.id,
  columns: columns.map(({ id, name }) => ({ id, name })),
});

/** 列名要写得和表头一样，不猜。 */
export function matchColumn(columns: readonly GridColumn[], name: string): GridColumn | null {
  const plain = (text: string) => plainName(text.normalize("NFKC")).toLowerCase();
  const wanted = plain(name);
  const found = columns.find(({ label }) => plain(label) === wanted);
  return found ?? columns.find(({ id }) => id === name.trim()) ?? null;
}

/** 写错时把有哪些列告诉模型。 */
export function findColumn(columns: readonly GridColumn[], name: string): GridColumn {
  const found = matchColumn(columns, name);
  if (found) return found;
  throw new ToolInputError(
    `没有“${clipText(plainName(name), 60)}”这一列。能用的列：\n${quoteNames(columns.map(({ label }) => label))}`,
  );
}

export function matchRows(
  snapshot: GridSnapshot,
  wanted: readonly GridCondition[],
  { sum, groupBy }: TotalsWanted = { sum: [], groupBy: null },
): GridMatches {
  const labelOf = (name: string) => findColumn(snapshot.columns, name).label;
  const conditions = wanted.map((condition) => ({
    ...condition,
    column: labelOf(condition.column),
  }));
  const totals = { sum: sum.map(labelOf), groupBy: groupBy === null ? null : labelOf(groupBy) };
  try {
    const result = runTableQuery(asContent(snapshot.table), {
      table: null,
      filters: conditions.flatMap(toFilters),
      ...totals,
      limit: snapshot.rows.length,
    });
    return {
      conditions,
      rows: result.rows.map(({ anchor }) => snapshot.rows[Number(anchor)]!),
      unrecognized: result.unrecognized,
      blank: result.blank,
      scanned: result.rowCount,
      sums: result.sums,
      groups: result.groups,
    };
  } catch (error) {
    if (libraryErrorCode(error) !== "invalid-request") throw error;
    throw new ToolInputError(INVALID_CONDITION);
  }
}

/** 最后一行是“合计”这样的汇总行时返回它，说法和问答一致。没有读到底时不知道，不算。 */
export function totalRow({ rows, table, complete }: GridSnapshot): LabeledRow | null {
  const last = rows.findLastIndex(({ row }) =>
    Object.values(row.cells).some(({ shown }) => shown.trim()),
  );
  if (!complete || last < 0) return null;
  const only = { ...table, rows: [table.rows[last]!] };
  const { summaryCount } = runTableQuery(asContent(only), { table: null, filters: [], limit: 1 });
  return summaryCount === 1 ? rows[last]! : null;
}

const asContent = (table: ParsedTable) => ({
  format: "xlsx" as const,
  title: null,
  blocks: [],
  tables: [table],
  charCount: 0,
  warnings: [],
});

const INVALID_CONDITION =
  "条件的值不能用：at-least、at-most 要一个数字或日期（YYYY-MM-DD），contains、not-contains 要一段文字，empty、not-empty 不要值。";

const DATE_LIKE = /^\s*\d{4}\s*[-/年]\s*\d/u;

const invalidCondition = () => new LibraryError("invalid-request", "value");

export function toFilters({ column, test, values }: GridCondition): LibraryTableFilter[] {
  const [value] = values;
  const one = () => {
    if (value === undefined || values.length > 1) throw invalidCondition();
    return value;
  };
  switch (test) {
    case "is":
      if (values.length === 0) throw invalidCondition();
      return [{ column, op: "one-of", values }];
    // 几个都不是：一个一个排除。
    case "is-not":
      if (values.length === 0) throw invalidCondition();
      return values.map((each) => ({ column, op: "not-equals", value: each }));
    case "contains":
    case "not-contains":
      return [{ column, op: test, value: one() }];
    case "at-least":
    case "at-most": {
      // 只写“2000”的是数，不是 2000 年。
      const date = DATE_LIKE.test(one()) ? parseLibraryDate(one()) : null;
      if (!date) return [{ column, op: test, value: one() }];
      return [
        {
          column,
          op: "date-range",
          ...(test === "at-least" ? { value: date.from } : { to: date.to }),
        },
      ];
    }
    case "empty":
    case "not-empty":
      if (values.length > 0) throw invalidCondition();
      return [{ column, op: test }];
  }
}

/** 现在是哪一行：内容和读到时一样才算。行号会变，先看原来的位置；有两行一样时不猜。 */
export function locateRow(
  rows: readonly LabeledRow[],
  { id, mark }: Pick<PlaceMark, "id" | "mark">,
): LabeledRow | null {
  const same = rows.filter(({ row }) => row.mark === mark);
  return same.find(({ row }) => row.rowId === id) ?? (same.length === 1 ? same[0]! : null);
}

/** 行号写成“12”或一段“12-40”。一段里没有的行号（空行、合计）跳过，两头必须有。 */
export function rowsInRange(rows: readonly LabeledRow[], text: string): LabeledRow[] | null {
  const range = /^(#?\d+(?:~\d+)?)\s*[-–—~至到]\s*(#?\d+(?:~\d+)?)$/u.exec(plainRef(text));
  if (!range) return null;
  const at = (wanted: string) =>
    rows.findIndex(({ label }) => label === wanted || label === `#${wanted}`);
  const [from, to] = [at(range[1]!), at(range[2]!)];
  return from >= 0 && to >= from ? rows.slice(from, to + 1) : null;
}
