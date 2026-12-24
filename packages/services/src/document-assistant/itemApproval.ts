import type { AssistantDb } from "./database.js";
import { insertChange, listItemChanges, updateChange } from "./ledgerStore.js";
import { type ItemRow, placesOf, updateItem } from "./planStore.js";

/** 用户同意了一项：拆成清单里的一处一处，等着写。写之前就知道写不了的，一起列出来。 */
export function approveItem(db: AssistantDb, item: ItemRow, approvedAt: number, now: number): void {
  for (const place of placesOf(item))
    insertChange(db, ownerOf(item), place, place.reason ? "skipped" : "ready", now);
  updateItem(db, item.id, { state: "approved", approved_at: approvedAt, places: null });
}

/** 没有打勾。做到一半才发现要问的，清单里已经有了，改成不做。 */
export function declineItem(db: AssistantDb, item: ItemRow, now: number): void {
  for (const place of placesOf(item))
    insertChange(
      db,
      ownerOf(item),
      { ...place, reason: place.reason ?? "declined" },
      "skipped",
      now,
    );
  for (const { id } of listItemChanges(db, item.id, "ready"))
    updateChange(db, id, { state: "skipped", reason: "declined", at: now });
  updateItem(db, item.id, { state: "declined", places: null });
}

const ownerOf = ({ task_id: taskId, id: itemId, document, action }: ItemRow) => ({
  taskId,
  itemId,
  document,
  action,
});
