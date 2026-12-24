import type { EditSpot } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { statement } from "./database.js";
import { dropReady, listChanges, updateChange } from "./ledgerStore.js";
import { voidCards, voidItems } from "./planStore.js";
import { requireTask, stopTask, updateTask } from "./taskStore.js";

/**
 * 清掉这个任务存着的改动前后内容、计划里的例子和待发的请求；对话，和改了几处、什么时候改的留着。
 * 没做完的只能重新出计划；没有结果的已经没法核对，请用户自己看。正在做的不能清，由调用的人先挡住。
 */
export function clearOriginals(db: AssistantDb, taskId: string, now: number): void {
  const task = requireTask(db, taskId);
  for (const change of listChanges(db, taskId, "sending"))
    updateChange(db, change.id, { state: "unknown", at: now });
  for (const change of listChanges(db, taskId, "applied"))
    if (change.undoable === 1 && !change.reason)
      updateChange(db, change.id, { reason: "original-cleared" });
  dropReady(db, taskId);
  voidCards(db, taskId);
  voidItems(db, taskId);
  // 位置里也有文档的内容：评论划中的原文、行名、小标题。只留是第几行、哪一列。
  for (const { id, spot } of listChanges(db, taskId))
    updateChange(db, id, { spot: JSON.stringify(withoutText(JSON.parse(spot) as EditSpot)) });
  for (const table of ["messages", "task_documents"] as const) clearHeadings(db, table, taskId);
  for (const sql of [
    "UPDATE changes SET before = NULL, after = NULL, shown = NULL WHERE task_id = ?",
    "UPDATE steps SET body = NULL, state = 'settled' WHERE task_id = ?",
    "UPDATE compositions SET change = NULL WHERE task_id = ?",
    "UPDATE items SET work = NULL, places = NULL WHERE task_id = ?",
    "UPDATE cards SET body = '', aside = NULL WHERE task_id = ?",
    // 摘要是内容的短哈希，状态、金额这类取值少的能逐个试出来。
    "DELETE FROM marks WHERE task_id = ?",
  ])
    statement(db, sql).run(taskId);
  if (task.state === "waiting") stopTask(db, taskId, { reason: "user" }, now);
  updateTask(db, taskId, { originals_until: null, undoing: null, unhandled: "[]" }, now);
}

/** “读到哪里”也写着小标题。 */
function clearHeadings(
  db: AssistantDb,
  table: "messages" | "task_documents",
  taskId: string,
): void {
  const rows = db
    .prepare(`SELECT rowid AS row, reading FROM ${table} WHERE task_id = ? AND reading IS NOT NULL`)
    .all(taskId) as Array<{ row: number; reading: string }>;
  const update = db.prepare(`UPDATE ${table} SET reading = ? WHERE rowid = ?`);
  for (const { row, reading } of rows) {
    const cleared: unknown = JSON.parse(reading, (key, value: unknown) =>
      key === "heading" ? null : value,
    );
    update.run(JSON.stringify(cleared), row);
  }
}

function withoutText(spot: EditSpot): EditSpot {
  switch (spot.kind) {
    case "paragraph":
    case "table-cell":
      return { ...spot, heading: null };
    case "row":
    case "cell":
      return { ...spot, name: "" };
    case "comment":
      return { ...spot, quote: "" };
    case "grid":
    case "document":
      return spot;
  }
}
