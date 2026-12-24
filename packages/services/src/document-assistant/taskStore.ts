import {
  ASSISTANT_LIMITS,
  type AssistantStop,
  type AssistantTaskState,
  ConnectorError,
  type LibraryModelRef,
} from "@mcode/shared";
import { type AssistantDb, statement } from "./database.js";
import { updateRow } from "./jsonColumns.js";

export interface TaskRow {
  id: string;
  thread_id: string;
  state: AssistantTaskState;
  /** 正在退回，或退到一半停住了：values 逐处写回原值，version 整篇退回。 */
  undoing: "values" | "version" | null;
  /** 第几次点退回；一处在这一次里试过就不再试。 */
  undo_round: number;
  /** 整篇退回的卡片都不勾时，回到原来的状态。 */
  state_before_card: AssistantTaskState | null;
  provider_id: string;
  model_id: string;
  stop: string | null;
  stop_requested: number;
  claimed_by: string | null;
  claimed_at: number | null;
  claims: number;
  rounds: number;
  worked_ms: number;
  /** 正在读第几篇。 */
  reading_document: number | null;
  comments_declined: number;
  /** 计划点了“先不做”。 */
  declined: number;
  /** 停住或等着的时候用户又说了话，还没有回答完，或新计划还没有决定。 */
  talking: number;
  /** 同意过的计划里 AI 写的话；还没有同意过时为 null。 */
  plan_note: string | null;
  /** 这一次从什么时候开始写，用来估还要多久。 */
  running_at: number | null;
  /** 做完以后 AI 的说明。 */
  note: string | null;
  todos: string;
  new_comments: number;
  /** 计划里就写明不处理的评论，JSON 数组。 */
  unhandled: string;
  originals_until: number | null;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
}

const DAY_MS = 24 * 60 * 60_000;

/** 本机的原值留到什么时候。 */
export const originalsUntil = (now: number) => now + ASSISTANT_LIMITS.originalsDays * DAY_MS;

const WORKING = "state IN ('reading', 'running')";

export function insertTask(
  db: AssistantDb,
  task: { id: string; threadId: string; model: LibraryModelRef },
  now: number,
): void {
  statement(
    db,
    `INSERT INTO tasks (id, thread_id, state, provider_id, model_id, started_at, updated_at)
    VALUES (?, ?, 'reading', ?, ?, ?, ?)`,
  ).run(task.id, task.threadId, task.model.providerId, task.model.modelId, now, now);
}

export function findTask(db: AssistantDb, id: string): TaskRow | null {
  const row = statement(db, "SELECT * FROM tasks WHERE id = ?").get(id);
  return (row as TaskRow | undefined) ?? null;
}

export function requireTask(db: AssistantDb, id: string): TaskRow {
  const row = findTask(db, id);
  if (!row) throw new ConnectorError("not-found");
  return row;
}

export function listTasks(db: AssistantDb, threadId: string): TaskRow[] {
  return statement(db, "SELECT * FROM tasks WHERE thread_id = ? ORDER BY started_at, rowid").all(
    threadId,
  ) as unknown as TaskRow[];
}

export function updateTask(
  db: AssistantDb,
  id: string,
  columns: Partial<Omit<TaskRow, "id" | "thread_id">>,
  now: number,
): void {
  updateRow<TaskRow>(db, "tasks", { id }, { ...columns, updated_at: now });
  statement(
    db,
    "UPDATE threads SET updated_at = ? WHERE id = (SELECT thread_id FROM tasks WHERE id = ?)",
  ).run(now, id);
}

/** 有进程在做，而且心跳还在。系统时间往回调过时，记下的时间在将来，也算没有心跳。 */
export function isHeld(task: TaskRow, now: number, staleMs: number): boolean {
  return task.claimed_at !== null && Math.abs(now - task.claimed_at) <= staleMs;
}

export function claimTask(db: AssistantDb, id: string, token: string, now: number): void {
  statement(
    db,
    "UPDATE tasks SET claimed_by = ?, claimed_at = ?, claims = claims + 1 WHERE id = ?",
  ).run(token, now, id);
}

/** 心跳。认领已经不是自己的时返回 null。 */
export function keepClaim(
  db: AssistantDb,
  id: string,
  token: string,
  now: number,
): { stopRequested: boolean } | null {
  const row = statement(
    db,
    `UPDATE tasks SET claimed_at = ? WHERE id = ? AND claimed_by = ? AND ${WORKING}
    RETURNING stop_requested`,
  ).get(now, id, token) as { stop_requested: number } | undefined;
  return row ? { stopRequested: row.stop_requested === 1 } : null;
}

/** 停下、做完或等用户：放开认领和占住的文档。 */
export function leaveTask(
  db: AssistantDb,
  id: string,
  columns: Partial<Omit<TaskRow, "id" | "thread_id">> & { state: AssistantTaskState },
  now: number,
): void {
  updateTask(
    db,
    id,
    {
      claimed_by: null,
      claimed_at: null,
      stop_requested: 0,
      reading_document: null,
      ...columns,
    },
    now,
  );
  statement(db, "DELETE FROM locks WHERE task_id = ?").run(id);
}

export function stopTask(db: AssistantDb, id: string, stop: AssistantStop, now: number): void {
  leaveTask(db, id, { state: "stopped", stop: JSON.stringify(stop), finished_at: now }, now);
}

export function hasAbandoned(db: AssistantDb, now: number, staleMs: number): boolean {
  const rows = statement(db, `SELECT * FROM tasks WHERE ${WORKING}`).all() as unknown as TaskRow[];
  return rows.some((task) => !isHeld(task, now, staleMs));
}

/** 做到一半、又没有心跳的：那个进程已经退出，或电脑休眠过。不自动接着写。 */
export function stopAbandoned(db: AssistantDb, now: number, staleMs: number): void {
  const rows = statement(db, `SELECT * FROM tasks WHERE ${WORKING}`).all() as unknown as TaskRow[];
  for (const task of rows)
    if (!isHeld(task, now, staleMs)) stopTask(db, task.id, { reason: "interrupted" }, now);
}

/** 几篇文档都要占到才算；别的任务正在改其中一篇时抛 busy。 */
export function lockDocuments(
  db: AssistantDb,
  taskId: string,
  documents: ReadonlyArray<{ connector: string; remoteId: string }>,
): void {
  for (const { connector, remoteId } of documents) {
    statement(
      db,
      "INSERT INTO locks (connector, remote_id, task_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    ).run(connector, remoteId, taskId);
    if (lockHolder(db, connector, remoteId) !== taskId) throw new ConnectorError("busy");
  }
}

export function lockHolder(db: AssistantDb, connector: string, remoteId: string): string | null {
  const row = statement(db, "SELECT task_id FROM locks WHERE connector = ? AND remote_id = ?").get(
    connector,
    remoteId,
  ) as { task_id: string } | undefined;
  return row?.task_id ?? null;
}
