import { type AssistantDb, statement } from "./database.js";

/** 库里的 JSON 只由本模块写入。一格坏了按空处理，不让整段对话打不开。 */
export function readJson<T>(value: string | null, empty: T): T {
  if (value === null) return empty;
  try {
    return JSON.parse(value) as T;
  } catch {
    return empty;
  }
}

type Column = string | number | null;

/** 只改给出的几列。列名都是代码里写死的。 */
export function updateRow<Row extends object>(
  db: AssistantDb,
  table: "tasks" | "task_documents" | "cards" | "items" | "changes" | "steps",
  key: Readonly<Record<string, Column>>,
  columns: { [Name in keyof Row]?: Row[Name] },
): boolean {
  const values = columns as Record<string, Column | undefined>;
  const names = Object.keys(values).filter((name) => values[name] !== undefined);
  if (names.length === 0) return false;
  const where = Object.keys(key).map((name) => `${name} = :key_${name}`);
  const params = Object.fromEntries([
    ...names.map((name) => [name, values[name]!] as const),
    ...Object.entries(key).map(([name, value]) => [`key_${name}`, value] as const),
  ]) as Record<string, Column>;
  const sql = `UPDATE ${table} SET ${names.map((name) => `${name} = :${name}`).join(", ")}
    WHERE ${where.join(" AND ")}`;
  return statement(db, sql).run(params).changes === 1;
}
