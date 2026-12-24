import { ConnectorError } from "@mcode/shared";
import { type AssistantDb, statement } from "./database.js";
import { bodyOf, type ChangeRow, findChange, listSteps, updateChange } from "./ledgerStore.js";
import { clearOriginals } from "./originals.js";
import type { AssistantParts } from "./parts.js";
import { bookGivenUp } from "./stepBooking.js";
import type { TaskActions } from "./taskActions.js";
import type { TaskRunner } from "./taskRunner.js";
import { findTask, listTasks, requireTask, type TaskRow, updateTask } from "./taskStore.js";
import { deleteThread, findThread } from "./threadStore.js";

/** 对做过的事：说明不确定的几处、清掉原值、删掉对话。 */
export class HistoryActions {
  constructor(
    private readonly parts: AssistantParts,
    private readonly runner: TaskRunner,
    private readonly actions: TaskActions,
  ) {}

  /** 用户到平台里看过，告诉我们写成了没有。已经有结果的跳过。 */
  async resolveChanges(changeIds: readonly string[], applied: boolean): Promise<void> {
    await this.actions.stopAbandoned();
    await this.parts.database.write((db) => {
      const now = Date.now();
      for (const id of new Set(changeIds)) {
        const change = findChange(db, id);
        const task = change && findTask(db, change.task_id);
        if (!task) continue;
        // 停在正在写的，也是说不清；用户说了以后，接着做时不能再发。
        const isLeft = change.state === "sending" && task.state === "stopped";
        if (isLeft) settleSending(db, change, now);
        if (isLeft || change.state === "unknown") resolve(db, change, applied, now);
      }
    }, undefined);
    this.parts.notifier.changed();
  }

  /** null 是全部，正在做的跳过。 */
  async clearOriginals(taskId: string | null): Promise<void> {
    const { database, notifier } = this.parts;
    await this.actions.stopAbandoned();
    const cleared = await database.write((db) => {
      const now = Date.now();
      const tasks = taskId ? [requireTask(db, taskId)] : allTasks(db);
      if (taskId && isWorking(tasks[0]!)) throw new ConnectorError("busy");
      const idle = tasks.filter((task) => !isWorking(task));
      for (const { id } of idle) clearOriginals(db, id, now);
      return new Set(idle.map(({ id }) => id));
    }, new Set<string>());
    await database.scrub();
    this.runner.forget(cleared);
    notifier.changed();
  }

  /** 正在做的先停下；别的进程在做的，删掉以后它也不会再发出新的。 */
  async removeThread(threadId: string): Promise<void> {
    const { database, notifier } = this.parts;
    const taskIds = await database.write((db) => {
      if (!findThread(db, threadId)) return [];
      const tasks = listTasks(db, threadId);
      for (const task of tasks)
        if (isWorking(task)) updateTask(db, task.id, { stop_requested: 1 }, Date.now());
      return tasks.map(({ id }) => id);
    }, []);
    for (const id of taskIds) this.runner.stop(id);
    await Promise.all(taskIds.map((id) => this.runner.whenIdle(id)));
    await database.write((db) => deleteThread(db, threadId), false);
    await database.scrub();
    this.runner.forget(new Set(taskIds));
    notifier.changed();
  }
}

const isWorking = ({ state }: TaskRow) => state === "reading" || state === "running";

const allTasks = (db: AssistantDb) =>
  statement(db, "SELECT * FROM tasks").all() as unknown as TaskRow[];

function resolve(db: AssistantDb, change: ChangeRow, applied: boolean, now: number): void {
  if (change.undoing === 1)
    updateChange(db, change.id, {
      state: applied ? "undone" : "applied",
      undoing: 0,
      issue: null,
      at: now,
    });
  else
    updateChange(db, change.id, {
      state: applied ? "applied" : "not-applied",
      issue: null,
      at: now,
    });
}

/** 这一步不再核对，也不再发；里面别的几处一起变成说不清的。 */
function settleSending(db: AssistantDb, change: ChangeRow, now: number): void {
  const step = listSteps(db, change.task_id).find(
    (candidate) =>
      candidate.state !== "settled" &&
      bodyOf(candidate)?.places.some(({ changeId }) => changeId === change.id),
  );
  if (step) bookGivenUp(db, step, now);
}
