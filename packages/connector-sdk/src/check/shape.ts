import { isFields } from "../runtime/peer.js";
import { t } from "./language.js";

/** 检查一个值，把不合格的地方连同位置记下来。只说类型，不打印值。 */
export type Shape = (value: unknown, path: string, issues: string[]) => void;

export function findIssues(shape: Shape, value: unknown, path: string): string[] {
  const issues: string[] = [];
  shape(value, path, issues);
  return issues;
}

const fail = (issues: string[], path: string, zh: string, en: string) =>
  issues.push(`${path}: ${t(zh, en)}`);

const failType = (issues: string[], path: string, zh: string, en: string, value: unknown) =>
  value === undefined
    ? fail(issues, path, "缺少这个字段", "missing")
    : fail(issues, path, `${zh}，实际是 ${kindOf(value)}`, `${en}, got ${kindOf(value)}`);

function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export const anything: Shape = () => undefined;

export function text(options: { min?: number; max?: number } = {}): Shape {
  const { min = 0, max = Number.POSITIVE_INFINITY } = options;
  return (value, path, issues) => {
    if (typeof value !== "string") failType(issues, path, "应为字符串", "expected a string", value);
    else if (value.trim().length < min) fail(issues, path, "不能为空", "must not be empty");
    else if (value.length > max)
      fail(
        issues,
        path,
        `有 ${value.length} 个字符，最多 ${max} 个`,
        `is ${value.length} characters long, the limit is ${max}`,
      );
  };
}

export function matching(pattern: RegExp, zh: string, en: string): Shape {
  return (value, path, issues) => {
    if (typeof value !== "string") text()(value, path, issues);
    else if (!pattern.test(value)) fail(issues, path, zh, en);
  };
}

export function number(min = 0, max = Number.MAX_SAFE_INTEGER): Shape {
  return (value, path, issues) => {
    if (typeof value !== "number") failType(issues, path, "应为数字", "expected a number", value);
    else if (!(value >= min && value <= max))
      fail(issues, path, `应在 ${min} 到 ${max} 之间`, `must be between ${min} and ${max}`);
  };
}

export function integer(min?: number, max?: number): Shape {
  const inRange = number(min, max);
  return (value, path, issues) => {
    inRange(value, path, issues);
    if (typeof value === "number" && !Number.isInteger(value))
      fail(issues, path, "应为整数", "expected an integer");
  };
}

export const flag: Shape = (value, path, issues) => {
  if (typeof value !== "boolean")
    failType(issues, path, "应为 true 或 false", "expected true or false", value);
};

export function oneOf(...allowed: ReadonlyArray<string | boolean>): Shape {
  return (value, path, issues) => {
    if (!allowed.includes(value as string))
      // 类型对、内容不对时不写实际的值：里面可能是公司内容。
      (typeof value === typeof allowed[0] ? fail : failType)(
        issues,
        path,
        `只能是 ${allowed.join("、")}`,
        `must be one of ${allowed.join(", ")}`,
        value,
      );
  };
}

export function nullable(shape: Shape): Shape {
  return (value, path, issues) => {
    if (value !== null) shape(value, path, issues);
  };
}

export function optional(shape: Shape): Shape {
  return (value, path, issues) => {
    if (value !== undefined) shape(value, path, issues);
  };
}

export function list(shape: Shape, options: { min?: number; max?: number } = {}): Shape {
  const { min = 0, max = Number.POSITIVE_INFINITY } = options;
  return (value, path, issues) => {
    if (!Array.isArray(value)) {
      failType(issues, path, "应为数组", "expected an array", value);
      return;
    }
    if (value.length < min) fail(issues, path, `至少 ${min} 项`, `needs at least ${min}`);
    if (value.length > max)
      fail(
        issues,
        path,
        `有 ${value.length} 项，最多 ${max} 项`,
        `has ${value.length} items, the limit is ${max}`,
      );
    value.forEach((item, index) => shape(item, `${path}[${index}]`, issues));
  };
}

/** strict 时多出来的字段也算错，用在 plugin.json；协议里多出来的字段会被忽略。 */
export function record(fields: Record<string, Shape>, options: { strict?: boolean } = {}): Shape {
  return (value, path, issues) => {
    if (!isFields(value)) {
      failType(issues, path, "应为对象", "expected an object", value);
      return;
    }
    for (const [key, shape] of Object.entries(fields)) shape(value[key], `${path}.${key}`, issues);
    if (!options.strict) return;
    for (const key of Object.keys(value))
      if (!Object.hasOwn(fields, key))
        fail(issues, `${path}.${key}`, "不认识的字段", "unknown field");
  };
}
