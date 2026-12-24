import type { EditCondition } from "../../connectors/editingData.js";
import { isObject, type JsonObject, optionalText } from "../shape.js";
import { parseArea } from "../csvPage.js";
import { cellAt, type SheetCell, type SheetRow } from "./sheetGrid.js";
import { compareCells, dateOf, writtenCell } from "./sheetText.js";

/** 在线表格的筛选条件：看懂网页上现在的筛选，和写一个新的筛选视图。 */

type Test = (cell: SheetCell) => boolean;

/** 官方列出的比较方式。 */
const OPERATORS: Readonly<Record<string, (cell: SheetCell, value: string) => boolean>> = {
  equal: same,
  "not-equal": (cell, value) => !same(cell, value),
  contains: ({ shown }, value) => shown.includes(value),
  "not-contains": ({ shown }, value) => !shown.includes(value),
  "starts-with": ({ shown }, value) => shown.startsWith(value),
  "not-starts-with": ({ shown }, value) => !shown.startsWith(value),
  "ends-with": ({ shown }, value) => shown.endsWith(value),
  "not-ends-with": ({ shown }, value) => !shown.endsWith(value),
  greater: (cell, value) => (compare(cell, value) ?? 0) > 0,
  "greater-equal": (cell, value) => (compare(cell, value) ?? -1) >= 0,
  less: (cell, value) => (compare(cell, value) ?? 0) < 0,
  "less-equal": (cell, value) => (compare(cell, value) ?? 1) <= 0,
};

const compare = (cell: SheetCell, value: string) => compareCells(cell, writtenCell(value));

/** 都是数或都是日期时比大小，不看显示成什么样；其余比文字。 */
function same(cell: SheetCell, value: string): boolean {
  const order = compare(cell, value);
  return order === null ? cell.shown.trim() === value.trim() : order === 0;
}

/** 被现在的筛选挡住、用户看不到的行。按颜色筛的读不到颜色，不算在内。 */
export function filteredRows(filter: JsonObject, rows: readonly SheetRow[]): Set<number> {
  if (!isObject(filter.criteria) || !optionalText(filter, "range")) return new Set();
  const area = parseArea(filter.range);
  const tests = Object.entries(filter.criteria).flatMap(([offset, criterion]) => {
    const test = isObject(criterion) ? readCriterion(criterion) : null;
    return test && /^\d+$/u.test(offset) ? [{ column: area.left + Number(offset), test }] : [];
  });
  return new Set(
    rows
      .filter(({ row }) => row > area.top && row <= area.bottom)
      .filter((row) => tests.some(({ column, test }) => !test(cellAt(row, column))))
      .map(({ row }) => row),
  );
}

function readCriterion(criterion: JsonObject): Test | null {
  const visible = criterion.visibleValues ?? criterion.values;
  if (criterion.filterType === "values" && Array.isArray(visible)) {
    const values = new Set(visible.map((value) => String(value).trim()));
    return ({ shown }) => values.has(shown.trim());
  }
  if (criterion.filterType !== "condition" || !Array.isArray(criterion.conditions)) return null;
  const tests: Test[] = [];
  for (const condition of criterion.conditions) {
    const { operator, value } = isObject(condition) ? condition : {};
    const run = OPERATORS[String(operator)];
    // 有一条看不懂就都不算，不猜哪些行被挡住了。
    if (!run) return null;
    tests.push((cell) => run(cell, String(value ?? "")));
  }
  return criterion.conditionOperator === "or"
    ? (cell) => tests.some((test) => test(cell))
    : (cell) => tests.every((test) => test(cell));
}

interface Operation {
  operator: string;
  value: string;
}

/**
 * 一列的几个条件写成一个筛选条件，平台规定最多两条比较；写不成的，把现在符合的值一个个列出来。
 * 日期怎么比官方没有说明，也用列出来的办法。
 */
export function toCriterion(
  column: number,
  conditions: readonly EditCondition[],
  cells: readonly SheetCell[],
): JsonObject {
  const operations = conditions.map(toOperations);
  const flat = operations.flatMap((list) => list ?? []);
  if (!operations.includes(null) && flat.length <= 2)
    return { column, filterType: "condition", conditions: flat, conditionOperator: "and" };
  const matched = cells
    .filter((cell) => conditions.every((condition) => passes(condition, cell)))
    .map(({ shown }) => shown);
  const wanted = conditions.flatMap(({ test, values }) => (test === "is" ? values : []));
  // 现在一行都不符合时，列出要找的值，以后有了就能看到。
  const visibleValues = [...new Set(matched.length > 0 ? matched : wanted)];
  return { column, filterType: "values", visibleValues };
}

function toOperations({ test, values }: EditCondition): Operation[] | null {
  if (values.some((value) => dateOf(value))) return null;
  const each = (operator: string) => values.map((value) => ({ operator, value }));
  switch (test) {
    case "is":
      return values.length === 1 ? each("equal") : null;
    case "is-not":
      return each("not-equal");
    case "contains":
      return each("contains");
    case "not-contains":
      return each("not-contains");
    case "at-least":
      return each("greater-equal");
    case "at-most":
      return each("less-equal");
    case "empty":
    case "not-empty":
      return null;
  }
}

function passes({ test, values }: EditCondition, cell: SheetCell): boolean {
  const some = (operator: string) => values.some((value) => OPERATORS[operator]!(cell, value));
  switch (test) {
    case "is":
      return some("equal");
    case "is-not":
      return !some("equal");
    case "contains":
      return some("contains");
    case "not-contains":
      return !some("contains");
    case "at-least":
      return some("greater-equal");
    case "at-most":
      return some("less-equal");
    case "empty":
      return !cell.shown.trim();
    case "not-empty":
      return cell.shown.trim() !== "";
  }
}
