import { LibraryError } from "@mcode/shared";
import type { EditCondition } from "#src/connectors/editingData.js";
import type { LibraryTableFilter } from "#src/library/catalog.js";
import { runTableQuery } from "#src/library/tableQuery.js";
import { beijingTime } from "./editValues.js";
import type { SheetRow } from "./sheetGrid.js";
import { typeOfColumn } from "./sheetValues.js";

/** 平台的筛选条件，一列一个。 */
export interface ColumnFilter {
  condition_id: string;
  filter_type: string;
  compare_type?: string;
  expected: string[];
}

const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?$/u;

/**
 * 一列的几个条件写成平台的一个。能直接表达的照写，以后新加的行也会筛；表达不了的，把现在符合的值一个个
 * 列出来，口径和在 Mcode 里按条件找行时相同。空格子也符合、又列不出来的为 null。
 */
export function filterOf(
  columnId: string,
  conditions: readonly EditCondition[],
  body: readonly SheetRow[],
  index: number,
): ColumnFilter | null {
  const shown = body.map(({ cells }) => cells[index]?.shown.trim() ?? "");
  const isNumber =
    typeOfColumn(body, index) === "number" && !shown.some((text) => text.includes("%"));
  const direct = directFilter(conditions, isNumber);
  if (direct) return { condition_id: columnId, ...direct };
  const expected = matching(conditions, shown);
  return expected && { condition_id: columnId, filter_type: "multiValue", expected };
}

function directFilter(
  conditions: readonly EditCondition[],
  isNumber: boolean,
): Omit<ColumnFilter, "condition_id"> | null {
  const [{ test, values: [value = ""] } = { test: "empty", values: [] }] = conditions;
  if (conditions.some(({ values }) => values.length !== 1 || !values[0])) return null;
  if (conditions.length === 1 && test === "contains")
    return { filter_type: "text", compare_type: "contains", expected: [value] };
  if (conditions.length === 1 && test === "not-contains")
    return { filter_type: "text", compare_type: "notContains", expected: [value] };
  if (!isNumber || conditions.some(({ values }) => !PLAIN_NUMBER.test(values[0]!))) return null;
  const number = (compare_type: string, ...expected: string[]) => ({
    filter_type: "number",
    compare_type,
    expected,
  });
  if (conditions.length === 1 && test === "at-least") return number("greaterOrEqual", value);
  if (conditions.length === 1 && test === "at-most") return number("lessOrEqual", value);
  const least = conditions.find((one) => one.test === "at-least")?.values[0];
  const most = conditions.find((one) => one.test === "at-most")?.values[0];
  return conditions.length === 2 && least && most ? number("between", least, most) : null;
}

/** 现在符合条件的有哪几种值。 */
function matching(conditions: readonly EditCondition[], shown: readonly string[]): string[] | null {
  const kinds = [...new Set(shown)];
  const found = kinds.length > 0 ? passing(conditions, kinds) : [];
  if (found === null || found.includes("")) return null;
  if (found.length > 0) return found;
  // 现在一行都没有，要的是这几个值时照样能建，以后有了就能看到。
  const [only] = conditions;
  return conditions.length === 1 && only!.test === "is" && only!.values.every(Boolean)
    ? [...new Set(only!.values)]
    : null;
}

function passing(conditions: readonly EditCondition[], kinds: readonly string[]): string[] | null {
  const column = "值";
  const table = {
    name: "",
    headingPath: [],
    columns: [column],
    rows: kinds.map((text, index) => ({ anchor: String(index), cells: [text] })),
    truncated: false,
  };
  const document = {
    format: "xlsx" as const,
    title: null,
    blocks: [],
    tables: [table],
    charCount: 0,
    warnings: [],
  };
  const filters = conditions.flatMap((condition) => filtersOf(column, condition));
  try {
    const { rows } = runTableQuery(document, { table: null, filters, limit: kinds.length });
    return rows.map(({ anchor }) => kinds[Number(anchor)]!);
  } catch (error) {
    if (error instanceof LibraryError) return null;
    throw error;
  }
}

function filtersOf(column: string, { test, values }: EditCondition): LibraryTableFilter[] {
  const [value = ""] = values;
  switch (test) {
    case "is":
      return [{ column, op: "one-of", values: [...values] }];
    case "is-not":
      return values.map((one) => ({ column, op: "not-equals", value: one }));
    case "at-least":
    case "at-most":
      if (beijingTime(value.slice(0, 10)) === null) return [{ column, op: test, value }];
      return [{ column, op: "date-range", ...(test === "at-least" ? { value } : { to: value }) }];
    default:
      return [{ column, op: test, value }];
  }
}
