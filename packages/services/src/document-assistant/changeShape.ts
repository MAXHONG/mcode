import type { EditChange, EditValue } from "#src/connectors/editingData.js";

/** 改动里的一处：change.items 里的下标，填格子时加上是哪一列。 */
export interface PlaceKey {
  target: number;
  columnId: string | null;
}

export const placeKey = (target: number, columnId: string | null) => `${target} ${columnId ?? ""}`;

/**
 * 只留下其中几处。返回的 targets 和新的 items 一一对应，是各自原来的下标；没有列表的动作（排序、新建视图、
 * 评论）只有一处，原样返回。
 */
export function narrowChange(
  change: EditChange,
  places: readonly PlaceKey[],
): { change: EditChange; targets: number[] } {
  if (!("items" in change)) return { change, targets: [0] };
  const targets = [...new Set(places.map(({ target }) => target))].sort((a, b) => a - b);
  if (change.action !== "set-values") return { change: pick(change, targets), targets };
  const columns = Map.groupBy(places, ({ target }) => target);
  const items = targets.map((target) => {
    const wanted = new Set(columns.get(target)!.map(({ columnId }) => columnId));
    const row = change.items[target]!;
    const values = Object.entries(row.values).filter(([columnId]) => wanted.has(columnId));
    return { ...row, values: Object.fromEntries(values) };
  });
  return { change: { ...change, items }, targets };
}

function pick<Change extends Extract<EditChange, { items: readonly unknown[] }>>(
  change: Change,
  targets: readonly number[],
): Change {
  return { ...change, items: targets.map((target) => change.items[target]) } as Change;
}

/** 这一处要写进去的文字，网址也算，一格一个；没有写东西的为空。 */
export function writtenTexts(change: EditChange, { target, columnId }: PlaceKey): string[] {
  switch (change.action) {
    case "set-text":
    case "insert-text":
      return [change.items[target]?.text ?? ""];
    case "set-values":
    case "add-rows": {
      const values = change.items[target]?.values ?? {};
      const wanted = columnId === null ? Object.values(values) : [values[columnId]];
      return wanted.flatMap((value) => (value ? valueText(value) : []));
    }
    case "reply":
      return [change.text];
    case "add-view":
      return [change.name];
    case "remove":
    case "sort":
    case "resolve":
      return [];
  }
}

/** 只换一小段时，看换完以后的整段：接在原来的网址后面，也是新的网址。 */
export function textsAfter(change: EditChange, key: PlaceKey, before: string | null): string[] {
  const item = change.action === "set-text" ? change.items[key.target] : undefined;
  if (!item || item.find === null || !before?.includes(item.find)) return writtenTexts(change, key);
  return [before.split(item.find).join(item.text)];
}

/** 样例给人看的样子；照抄别人、清空的没有文字。 */
export function shownValue(value: EditValue): string {
  switch (value.kind) {
    case "text":
    case "link":
      return value.text;
    case "number":
      return String(value.value);
    case "date":
      return value.date;
    case "options":
      return value.names.join("、");
    case "formula":
      return value.formula;
    case "flag":
      return value.value ? "是" : "否";
    case "people":
    case "empty":
      return "";
  }
}

function valueText(value: EditValue): string {
  switch (value.kind) {
    case "text":
      return value.text;
    case "link":
      return `${value.text}\n${value.url}`;
    case "formula":
      return value.formula;
    case "options":
      return value.names.join("\n");
    case "empty":
    case "number":
    case "date":
    case "flag":
    case "people":
      return "";
  }
}

/** 原来的内容会不会就这样没有了：删除、清空格子、把整段换成空的。 */
export function isRemoval(
  change: EditChange,
  { target, columnId }: PlaceKey,
  before: string | null,
): boolean {
  if (change.action === "remove") return true;
  if (!before?.trim()) return false;
  if (change.action === "set-values")
    return columnId !== null && change.items[target]?.values[columnId]?.kind === "empty";
  if (change.action !== "set-text") return false;
  const item = change.items[target];
  if (!item || item.text.trim()) return false;
  return item.find === null || item.find.trim() === before.trim();
}

/** 列里没有的选项，用户同意以后加进 newOptions 再写。 */
export function withNewOptions(
  change: EditChange,
  places: readonly PlaceKey[],
  existing: (columnId: string) => readonly string[],
): EditChange {
  if (change.action !== "set-values" && change.action !== "add-rows") return change;
  const added = new Map<string, { columnId: string; name: string }>();
  for (const { target, columnId } of places)
    for (const [column, value] of Object.entries(change.items[target]?.values ?? {}))
      if (value.kind === "options" && (columnId === null || columnId === column))
        for (const name of value.names.filter((name) => !existing(column).includes(name)))
          added.set(`${column} ${name}`, { columnId: column, name });
  return { ...change, newOptions: [...change.newOptions, ...added.values()] };
}
