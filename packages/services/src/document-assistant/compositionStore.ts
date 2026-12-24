import { randomUUID } from "node:crypto";
import type { EditChange } from "#src/connectors/editingData.js";
import { type AssistantDb, statement } from "./database.js";
import { readJson } from "./jsonColumns.js";

/** 模型写好、还没有写进文档的一批内容：出计划时给的样例，和同意以后分批写的。 */
interface CompositionRow {
  id: string;
  item_id: string;
  /** 和 change.items 一一对应，是各自在 items.work 里的下标。 */
  targets: readonly number[];
  change: EditChange;
}

export function insertComposition(
  db: AssistantDb,
  composition: Omit<CompositionRow, "id"> & { taskId: string },
  now: number,
): void {
  statement(
    db,
    `INSERT INTO compositions (id, task_id, item_id, targets, change, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    composition.taskId,
    composition.item_id,
    JSON.stringify(composition.targets),
    JSON.stringify(composition.change),
    now,
  );
}

/** 按写的先后。原值清掉以后的不返回。 */
export function listCompositions(db: AssistantDb, itemId: string): CompositionRow[] {
  const rows = statement(
    db,
    `SELECT id, item_id, targets, change FROM compositions
    WHERE item_id = ? AND change IS NOT NULL ORDER BY rowid`,
  ).all(itemId) as Array<{ id: string; item_id: string; targets: string; change: string }>;
  return rows.flatMap((row) => {
    const change = readJson<EditChange | null>(row.change, null);
    return change ? [{ ...row, targets: readJson<number[]>(row.targets, []), change }] : [];
  });
}
