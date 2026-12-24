import type { EditCondition } from "../../connectors/editingData.js";
import type { JsonObject } from "../shape.js";
import { UNCHECKED } from "../cellText.js";
import { dateOf } from "./sheetText.js";
import { shownOf, type TableField } from "./tableRecords.js";

/** 一条筛选规则，例如 {operator: "eq", operands: [列的编号, 值]}。 */
type Rule = JsonObject & { operator: string; operands: unknown[] };

/**
 * 几个条件写成 AI 表格视图的筛选，几条之间是“并且”；写不成的返回 null，不建一个意思不对的视图。
 * 官方写明视图里按日期只有“等于某一天”有确定的写法，范围不要自己推测。
 */
export function toViewFilter(
  conditions: ReadonlyArray<EditCondition & { field: TableField }>,
): Rule[] | null {
  const rules: Rule[] = [];
  for (const { field, test, values } of conditions) {
    const translated = translate(field, test, values);
    if (!translated) return null;
    // 平台只支持一层“并且”或“或者”：“等于其中一个”只能单独用。
    if (translated.operator === "or" && conditions.length > 1) return null;
    rules.push(translated);
  }
  return rules;
}

function translate(
  field: TableField,
  test: EditCondition["test"],
  values: readonly string[],
): Rule | null {
  const { id, column, type } = field;
  const rule = (operator: string, ...value: unknown[]): Rule => ({
    operator,
    operands: [id, ...value],
  });
  if (test === "empty" || test === "not-empty") {
    // 没有勾选的平台当成没有内容，和“空着”分不开。
    if (type === "checkbox") return null;
    return rule(test === "empty" ? "un_exist" : "exist");
  }
  const [first] = values;
  if (first === undefined) return null;
  const either = (rules: Rule[]): Rule =>
    rules.length === 1 ? rules[0]! : { operator: "or", operands: rules };
  if (test === "is-not" && values.length > 1 && column !== "option" && column !== "options")
    return null;
  switch (column) {
    case "text":
      switch (test) {
        case "is":
          return either(values.map((value) => rule("eq", value)));
        case "is-not":
          return rule("ne", first);
        case "contains":
          return rule("contain", first);
        case "not-contains":
          return rule("exclusive", first);
        default:
          return null;
      }
    case "number": {
      const numbers = values.map(Number);
      if (values.some((value) => !value.trim()) || !numbers.every(Number.isFinite)) return null;
      if (test === "is") return either(numbers.map((value) => rule("eq", value)));
      const operator = { "is-not": "ne", "at-least": "gte", "at-most": "lte" }[test as string];
      return operator ? rule(operator, numbers[0]) : null;
    }
    case "date": {
      const day = dateOf(first)?.day;
      if (!day || test !== "is" || values.length > 1) return null;
      return rule("date_eq", { type: "exact", timestamp: Date.parse(`${day}T00:00:00+08:00`) });
    }
    case "flag": {
      const known = [shownOf(true, field), UNCHECKED];
      if (values.length > 1 || !known.includes(first)) return null;
      if (test !== "is" && test !== "is-not") return null;
      return rule("eq", (first !== UNCHECKED) === (test === "is"));
    }
    case "option":
    case "options": {
      const partly = test === "contains" || test === "not-contains";
      if (!partly && test !== "is" && test !== "is-not") return null;
      const chosen = field.options.filter(({ name }) =>
        values.some((value) => (partly ? name.includes(value) : name === value)),
      );
      // 有一个选项不存在，筛出来的就和说的不一样。
      if (chosen.length === 0 || (!partly && chosen.length < values.length)) return null;
      const isWanted = test === "is" || test === "contains";
      return rule(
        isWanted ? "any_of" : "none_of",
        chosen.map((option) => option.id),
      );
    }
    // 人只给编号，按姓名筛不了；链接和其他类型没有写明怎么比。
    case "people":
    case "link":
    case "other":
      return null;
  }
}
