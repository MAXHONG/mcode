import type { AssistantDb } from "./database.js";
import { latestMark } from "./documentStore.js";
import { type ChangeRow, listItemChanges, updateChange } from "./ledgerStore.js";
import { type ItemRow, listItems, workOf } from "./planStore.js";

/** waiting 内容还没有写，或在等用户决定；failed 没有写成。 */
type Content = "waiting" | "failed";

/**
 * 同一行里既有同意以后才写的内容、又有别的格子要改时，先写内容；内容没有写成，别的格子也不改。
 * 不然回复没写出来，状态却改成了“已回复”，别人就不会再跟进这一行了。
 */
function contentOf(db: AssistantDb, item: ItemRow, ready: readonly ChangeRow[]) {
  const found = new Map<string, Content>();
  if (item.action !== "set-values" || item.written_later === 1 || ready.length === 0) return found;
  const contents = listItems(db, item.task_id).filter(
    (other) =>
      other.written_later === 1 &&
      other.document === item.document &&
      other.grid_id === item.grid_id &&
      other.action === item.action,
  );
  const rows = new Map<string, Content>();
  for (const content of contents) {
    const keyOf = rowKeys(db, content);
    for (const { target, state, reason } of listItemChanges(db, content.id)) {
      if (state === "applied" || reason === "unchanged") continue;
      const key = keyOf(target);
      if (key && rows.get(key) !== "failed")
        rows.set(key, state === "ready" ? "waiting" : "failed");
    }
  }
  if (rows.size === 0) return found;
  const keyOf = rowKeys(db, item);
  for (const { id, target } of ready) {
    const content = rows.get(keyOf(target) ?? "");
    if (content) found.set(id, content);
  }
  return found;
}

/** 两项里记的是出计划时读到的那一行，换成现在的位置和摘要再比：写过内容以后，那一行已经变了。 */
function rowKeys(db: AssistantDb, item: ItemRow): (target: number) => string | null {
  const work = workOf(item);
  const rows =
    work?.kind === "write-rows"
      ? work.rows
      : work?.kind === "change" && work.change.action === "set-values"
        ? work.change.items
        : [];
  return (target) => {
    const row = rows[target];
    if (!row) return null;
    const seen = { gridId: item.grid_id ?? "", id: row.rowId, mark: row.seen };
    const { id, mark } = latestMark(db, item.task_id, item.document, seen);
    return `${id} ${mark}`;
  };
}

/** 这一项里现在能写的；同一行的内容还在等用户决定的先放着。 */
export function readyNow(db: AssistantDb, item: ItemRow): ChangeRow[] {
  const ready = listItemChanges(db, item.id, "ready");
  const content = contentOf(db, item, ready);
  return ready.filter(({ id }) => content.get(id) !== "waiting");
}

/** 内容没有写成的几行，别的格子不改了，写明原因。 */
export function skipIncompleteRows(db: AssistantDb, item: ItemRow, now: number): void {
  for (const [id, content] of contentOf(db, item, listItemChanges(db, item.id, "ready")))
    if (content === "failed")
      updateChange(db, id, { state: "skipped", reason: "row-incomplete", at: now });
}
