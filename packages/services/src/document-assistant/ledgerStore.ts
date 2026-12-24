import { randomUUID } from "node:crypto";
import type {
  AssistantSkipReason,
  AssistantStepState,
  EditAction,
  EditColumnType,
} from "@mcode/shared";
import type { EditStep, SentStep } from "#src/connectors/editingData.js";
import { type AssistantDb, statement } from "./database.js";
import type { PlaceMark } from "./documentStore.js";
import { readJson, updateRow } from "./jsonColumns.js";
import type { PlannedPlace } from "./planStore.js";

/** do 做计划里的事；undo 逐处退回；restore 整篇退回；cleanup 把一串做到一半的撤掉。 */
export type StepKind = "do" | "undo" | "restore" | "cleanup";

export interface ChangeRow {
  id: string;
  task_id: string;
  item_id: string | null;
  document: number;
  target: number;
  column_id: string | null;
  action: EditAction;
  spot: string;
  state: AssistantStepState;
  undoing: number;
  undo_round: number;
  before: string | null;
  after: string | null;
  shown: string | null;
  undoable: number;
  reason: AssistantSkipReason | null;
  expects: EditColumnType | null;
  issue: string | null;
  /** 写这一处的那一步；一串的是第一步。退回时交给连接器的就是它。 */
  step_id: string | null;
  at: number | null;
}

/**
 * changeId 是清单里的哪一行，整篇退回没有；seen 是写之前读到的位置和摘要，写成以后对应到新的。mark 是核对时
 * 读到的整行，退回时靠它认行；有别人同时改了同一行时才有 noted：只有自己写的几格是新的，之后靠它分出哪些是
 * 别人改的。
 */
export type LedgerPlace = SentStep["places"][number] & {
  changeId: string | null;
  seen: PlaceMark | null;
  noted?: string;
};

/** 发出过的一步。原值清掉以后没有了，不能再核对和逐处退回。 */
export interface StepBody {
  request: string;
  previous: string | null;
  receipt: string | null;
  places: LedgerPlace[];
}

export interface StepRow {
  id: string;
  task_id: string;
  item_id: string | null;
  kind: StepKind;
  document: number;
  /** 一处要几次请求才做得完时，第一次的那一步；自己就是第一步时为 null。 */
  first_id: string | null;
  /** 后面还有几步没做完，断在这里时要先撤掉。 */
  follows: number;
  needs_grant: EditStep["grant"];
  resend: EditStep["resend"];
  body: string | null;
  /** sending 正在发或等核对；half 写成了，但这一串还没做完；settled 有结果了。 */
  state: "sending" | "half" | "settled";
  outcome: "applied" | "refused" | "unknown" | null;
  issue: string | null;
  resent: number;
  sent_at: number;
  settled_at: number | null;
}

export function insertChange(
  db: AssistantDb,
  owner: { taskId: string; itemId: string; document: number; action: EditAction },
  place: PlannedPlace,
  state: "ready" | "skipped",
  now: number,
): string {
  const id = randomUUID();
  statement(
    db,
    `INSERT INTO changes (id, task_id, item_id, document, target, column_id, action, spot, state,
      before, after, reason, expects, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    owner.taskId,
    owner.itemId,
    owner.document,
    place.target,
    place.columnId,
    owner.action,
    JSON.stringify(place.spot),
    state,
    place.before,
    place.after,
    place.reason ?? null,
    place.expects ?? null,
    state === "ready" ? null : now,
  );
  return id;
}

export function updateChange(
  db: AssistantDb,
  id: string,
  columns: Partial<Omit<ChangeRow, "id" | "task_id">>,
): void {
  updateRow<ChangeRow>(db, "changes", { id }, columns);
}

export function findChange(db: AssistantDb, id: string): ChangeRow | null {
  const row = statement(db, "SELECT * FROM changes WHERE id = ?").get(id);
  return (row as ChangeRow | undefined) ?? null;
}

export function listChanges(
  db: AssistantDb,
  taskId: string,
  state: AssistantStepState | null = null,
): ChangeRow[] {
  return statement(
    db,
    `SELECT * FROM changes WHERE task_id = :taskId AND (:state IS NULL OR state = :state)
    ORDER BY rowid`,
  ).all({ taskId, state }) as unknown as ChangeRow[];
}

export function listItemChanges(
  db: AssistantDb,
  itemId: string,
  state: AssistantStepState | null = null,
): ChangeRow[] {
  return statement(
    db,
    `SELECT * FROM changes WHERE item_id = :itemId AND (:state IS NULL OR state = :state)
    ORDER BY rowid`,
  ).all({ itemId, state }) as unknown as ChangeRow[];
}

/** AI 对资料库里这一篇的改动，最近的在前。没有写的不算。 */
export function listDocumentChanges(
  db: AssistantDb,
  libraryId: string,
  limit: number,
): ChangeRow[] {
  return statement(
    db,
    `SELECT c.* FROM changes c JOIN task_documents d
      ON d.task_id = c.task_id AND d.number = c.document
    WHERE d.library_id = ? AND c.state IN ('sending', 'applied', 'unknown', 'undone')
    ORDER BY c.at DESC, c.rowid DESC LIMIT ?`,
  ).all(libraryId, limit) as unknown as ChangeRow[];
}

/** AI 最近一次写这一篇是什么时候；没有写过时为 null。 */
export function lastChangedAt(db: AssistantDb, connector: string, remoteId: string): number | null {
  const row = statement(
    db,
    `SELECT MAX(c.at) AS at FROM changes c JOIN task_documents d
      ON d.task_id = c.task_id AND d.number = c.document
    WHERE d.connector = ? AND d.remote_id = ? AND c.state IN ('applied', 'unknown', 'undone')`,
  ).get(connector, remoteId) as { at: number | null };
  return row.at;
}

type ChangeCounts = Record<AssistantStepState, number>;

export function countChanges(db: AssistantDb, taskId: string): ChangeCounts {
  const counts: ChangeCounts = {
    ready: 0,
    sending: 0,
    applied: 0,
    "not-applied": 0,
    unknown: 0,
    skipped: 0,
    undone: 0,
  };
  const rows = statement(
    db,
    "SELECT state, COUNT(*) AS count FROM changes WHERE task_id = ? GROUP BY state",
  ).all(taskId) as Array<{ state: AssistantStepState; count: number }>;
  for (const { state, count } of rows) counts[state] = count;
  return counts;
}

/** 还没做的几处不做了。 */
export function skipReady(
  db: AssistantDb,
  taskId: string,
  reason: AssistantSkipReason,
  now: number,
): void {
  statement(
    db,
    "UPDATE changes SET state = 'skipped', reason = ?, at = ? WHERE task_id = ? AND state = 'ready'",
  ).run(reason, now, taskId);
}

/** 重新出计划：没有发出过的从账本里去掉，新计划里还要做的会重新列。 */
export function dropReady(db: AssistantDb, taskId: string): void {
  statement(db, "DELETE FROM changes WHERE task_id = ? AND state = 'ready'").run(taskId);
}

/** 还没做的一处换了新的写法，原来的不留在清单里。 */
export function dropChange(db: AssistantDb, id: string): void {
  statement(db, "DELETE FROM changes WHERE id = ? AND state = 'ready'").run(id);
}

export function insertStep(
  db: AssistantDb,
  step: Pick<
    StepRow,
    "id" | "task_id" | "item_id" | "kind" | "document" | "first_id" | "needs_grant" | "resend"
  > & {
    follows: boolean;
    body: StepBody;
  },
  now: number,
): void {
  statement(
    db,
    `INSERT INTO steps (id, task_id, item_id, kind, document, first_id, follows, needs_grant, resend,
      body, state, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?)`,
  ).run(
    step.id,
    step.task_id,
    step.item_id,
    step.kind,
    step.document,
    step.first_id,
    Number(step.follows),
    step.needs_grant,
    step.resend,
    JSON.stringify(step.body),
    now,
  );
}

export function updateStep(
  db: AssistantDb,
  id: string,
  columns: Partial<Omit<StepRow, "id" | "task_id">>,
): void {
  updateRow<StepRow>(db, "steps", { id }, columns);
}

/** 确定没有发出：账本里当作没有这一步。 */
export function deleteStep(db: AssistantDb, id: string): void {
  statement(db, "DELETE FROM steps WHERE id = ?").run(id);
}

export function findStep(db: AssistantDb, id: string): StepRow | null {
  const row = statement(db, "SELECT * FROM steps WHERE id = ?").get(id);
  return (row as StepRow | undefined) ?? null;
}

/** 一串几步做完了，或者撤掉了。 */
export function settleChain(db: AssistantDb, firstId: string): void {
  statement(
    db,
    "UPDATE steps SET state = 'settled' WHERE state = 'half' AND (id = :id OR first_id = :id)",
  ).run({ id: firstId });
}

/** 按发出的先后。 */
export function listSteps(
  db: AssistantDb,
  taskId: string,
  state: StepRow["state"] | null = null,
): StepRow[] {
  return statement(
    db,
    `SELECT * FROM steps WHERE task_id = :taskId AND (:state IS NULL OR state = :state)
    ORDER BY rowid`,
  ).all({ taskId, state }) as unknown as StepRow[];
}

/** 还留着请求和原值的几步，能逐处退回。 */
export function undoableSteps(db: AssistantDb, taskId: string): Set<string> {
  const rows = statement(db, "SELECT id FROM steps WHERE task_id = ? AND body IS NOT NULL").all(
    taskId,
  ) as Array<{ id: string }>;
  return new Set(rows.map(({ id }) => id));
}

export function bodyOf(step: StepRow): StepBody | null {
  return readJson<StepBody | null>(step.body, null);
}

export function toSentStep(grant: EditStep["grant"], body: StepBody): SentStep {
  return {
    request: body.request,
    grant,
    previous: body.previous,
    receipt: body.receipt,
    places: body.places.map(
      ({ changeId: _changeId, seen: _seen, noted: _noted, ...place }) => place,
    ),
  };
}
