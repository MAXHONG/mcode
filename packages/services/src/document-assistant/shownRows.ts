import type { AssistantRows } from "@mcode/shared";

const MAX_KEPT = 20;

/** 给用户看的筛选结果，界面按编号来取。只在内存里，不存进库；太多时丢掉最早的。 */
export class ShownRows {
  private readonly kept = new Map<string, AssistantRows>();

  put(rows: AssistantRows): void {
    this.kept.set(rows.id, rows);
    for (const id of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT) return;
      this.kept.delete(id);
    }
  }

  get(id: string): AssistantRows | null {
    return this.kept.get(id) ?? null;
  }

  /** null 是全部。 */
  drop(taskIds: ReadonlySet<string> | null): void {
    for (const [id, { taskId }] of this.kept)
      if (!taskIds || taskIds.has(taskId)) this.kept.delete(id);
  }
}
