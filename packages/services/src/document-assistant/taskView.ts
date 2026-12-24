import type {
  AssistantCard,
  AssistantDocument,
  AssistantItemProgress,
  AssistantNotice,
  AssistantResult,
  AssistantStop,
  AssistantTask,
  AssistantUnhandledComment,
  EditSpot,
} from "@mcode/shared";
import type { EditingAccount } from "#src/connectors/editing.js";
import type { AssistantDb } from "./database.js";
import { canRestore, type DocumentRow, listDocuments } from "./documentStore.js";
import { findGuide, guidesFor } from "./guides/index.js";
import { readJson } from "./jsonColumns.js";
import { type ChangeRow, listChanges, undoableSteps } from "./ledgerStore.js";
import {
  type CardRow,
  cardBody,
  currentCard,
  type ItemRow,
  labelsOf,
  listItems,
  type StoredTodo,
} from "./planStore.js";
import { nothingRead } from "./readingRecord.js";
import { findTask, isHeld, lockHolder, type TaskRow } from "./taskStore.js";
import { isUndoable } from "./undoChoice.js";

/** 至少写了这么多处，才估还要多久。 */
const MIN_TIMED = 5;

interface ViewContext {
  /** 这个进程的认领值。 */
  token: string;
  accounts: readonly EditingAccount[];
  claimStaleMs: number;
  now: number;
}

/** 界面看到的任务，全部从库里算出来，在哪个进程里做都一样。 */
export function toTaskView(db: AssistantDb, task: TaskRow, context: ViewContext): AssistantTask {
  const documents = listDocuments(db, task.id);
  const changes = listChanges(db, task.id);
  const isWorking = task.state === "reading" || task.state === "running";
  const card = task.state === "waiting" ? currentCard(db, task.id) : null;
  return {
    id: task.id,
    threadId: task.thread_id,
    state: task.state,
    undoing: task.undoing !== null,
    stopping: isWorking && task.stop_requested === 1,
    handledElsewhere:
      isWorking &&
      task.claimed_by !== context.token &&
      isHeld(task, context.now, context.claimStaleMs),
    documents: documents.map(toDocument),
    model: { providerId: task.provider_id, modelId: task.model_id },
    card: card && toCard(db, card, documents, context),
    plan: planOf(db, task, changes),
    declined: task.declined === 1,
    progress: progressOf(task, changes, context.now),
    stop:
      task.state === "stopped"
        ? readJson<AssistantStop>(task.stop, { reason: "interrupted" })
        : null,
    result: resultOf(db, task, documents, changes, context.now),
    startedAt: task.started_at,
    finishedAt: task.finished_at,
  };
}

function toDocument(row: DocumentRow): AssistantDocument {
  return {
    number: row.number,
    connector: row.connector,
    accountId: row.account_id,
    url: row.url,
    kind: row.kind,
    title: row.title,
    libraryId: row.library_id,
    role: row.role,
    coverage: readJson(
      row.reading,
      nothingRead({ kind: row.kind, isOnline: row.remote_id !== null }),
    ),
    version:
      row.version_state === "saved" && row.version_at !== null
        ? { savedAt: row.version_at, restorable: row.restorable === 1 }
        : null,
  };
}

/** 同意过的计划，每一项按清单数。原来的计划作废以后，做过的那几项还在。 */
function planOf(
  db: AssistantDb,
  task: TaskRow,
  changes: readonly ChangeRow[],
): AssistantTask["plan"] {
  if (task.plan_note === null) return null;
  const rows = Map.groupBy(changes, ({ item_id: itemId }) => itemId);
  const items = listItems(db, task.id).flatMap((item) => {
    const own = rows.get(item.id);
    return own && item.state !== "proposed" ? [toItemProgress(item, own)] : [];
  });
  return { note: task.plan_note, items };
}

function toItemProgress(item: ItemRow, rows: readonly ChangeRow[]): AssistantItemProgress {
  const count = (...states: Array<ChangeRow["state"]>) =>
    rows.filter(({ state }) => states.includes(state)).length;
  const missed = rows.filter(({ state }) => state === "skipped" || state === "not-applied");
  return {
    id: item.id,
    document: item.document,
    action: item.action,
    text: item.text,
    grid: item.grid,
    columns: labelsOf(item),
    danger: item.danger,
    total: rows.length,
    ready: count("ready", "sending"),
    applied: count("applied"),
    undone: count("undone"),
    unknown: count("unknown"),
    missed: [...Map.groupBy(missed, ({ reason }) => reason)]
      .map(([reason, entries]) => ({ reason, count: entries.length }))
      .sort((left, right) => right.count - left.count),
  };
}

/** 按这一次已经写好的几处用了多久来估；写得还太少，或不到一分钟，就不说。 */
function minutesLeft(
  { state, running_at: startedAt, undoing }: TaskRow,
  changes: readonly ChangeRow[],
  left: number,
  now: number,
): number | null {
  if (state !== "running" || startedAt === null) return null;
  const isDone = (change: ChangeRow) =>
    (undoing ? change.state === "undone" : isWritten(change.state)) &&
    change.at !== null &&
    change.at >= startedAt;
  const done = changes.filter(isDone).length;
  if (done < MIN_TIMED) return null;
  const minutes = (((now - startedAt) / done) * left) / 60_000;
  return minutes < 1 ? null : Math.ceil(minutes);
}

type Progress = AssistantTask["progress"];
type Counts = Omit<Progress, "minutesLeft">;

function progressOf(task: TaskRow, changes: readonly ChangeRow[], now: number): Progress {
  const counts =
    task.undoing !== null ? undoProgress(changes, task.undo_round) : writeProgress(task, changes);
  const left = counts.planned - counts.done - counts.skipped;
  return { ...counts, minutesLeft: minutesLeft(task, changes, left, now) };
}

function writeProgress(task: TaskRow, changes: readonly ChangeRow[]): Counts {
  const sending = changes.find(({ state }) => state === "sending");
  const current = sending ?? changes.find(({ state }) => state === "ready");
  const isRunning = task.state === "running";
  return {
    done: changes.filter(({ state }) => isWritten(state)).length,
    skipped: changes.filter(({ state }) => state === "skipped").length,
    planned: changes.length,
    current:
      isRunning && current
        ? { document: current.document, spot: JSON.parse(current.spot) as EditSpot }
        : task.state === "reading" && task.reading_document !== null
          ? { document: task.reading_document, spot: null }
          : null,
  };
}

const isWritten = (state: ChangeRow["state"]) =>
  state === "applied" || state === "not-applied" || state === "unknown";

/** 只数这一次要退的。这一次里试过、没有退成的都写着原因，没有写原因的是用户没有选的。 */
function undoProgress(changes: readonly ChangeRow[], round: number): Counts {
  const isTried = (change: ChangeRow) => change.undo_round === round;
  const done = changes.filter((change) => change.state === "undone" && isTried(change)).length;
  const left = changes.filter(
    (change) =>
      change.state === "sending" ||
      (change.state === "applied" && (!isTried(change) || change.reason !== null)),
  ).length;
  const current = changes.find(({ state }) => state === "sending");
  return {
    done,
    skipped: 0,
    planned: done + left,
    current: current
      ? { document: current.document, spot: JSON.parse(current.spot) as EditSpot }
      : null,
  };
}

/** 发过或跳过写入以后才有。正在发的，停住以后就是说不清的。 */
function resultOf(
  db: AssistantDb,
  task: TaskRow,
  documents: readonly DocumentRow[],
  changes: readonly ChangeRow[],
  now: number,
): AssistantResult | null {
  if (changes.every(({ state }) => state === "ready")) return null;
  const count = (state: ChangeRow["state"]) =>
    changes.filter((change) => change.state === state).length;
  const unknown = count("unknown") + (task.state === "stopped" ? count("sending") : 0);
  const kept = undoableSteps(db, task.id);
  const undoable = changes.filter((change) => isUndoable(change, kept));
  const skipped = (reason: ChangeRow["reason"]) =>
    changes.filter((change) => change.state === "skipped" && change.reason === reason).length;
  const [declined, leftOut] = [skipped("declined"), skipped("left-out")];
  const touched = new Set(
    changes.flatMap(({ state, document }) =>
      state === "applied" || state === "unknown" ? [document] : [],
    ),
  );
  return {
    counts: {
      applied: count("applied"),
      skipped: count("skipped") - declined - leftOut,
      declined,
      leftOut,
      notApplied: count("not-applied"),
      unknown,
      undone: count("undone"),
      notUndone: changes.filter(isNotUndone).length,
    },
    note: unknown + count("not-applied") === 0 ? task.note : null,
    todos: [
      ...readJson<StoredTodo[]>(task.todos, []).map((todo) =>
        "cannotSort" in todo
          ? todo
          : { text: todo.text, guide: todo.guide ? findGuide(todo.guide, now) : null },
      ),
      ...documents.filter((row) => row.version_state === "forbidden").map(permissionTodo(now)),
    ],
    comments: readJson<AssistantUnhandledComment[]>(task.unhandled, []),
    newComments: task.new_comments,
    undo: {
      values: undoable.length,
      locked: changes.filter((change) => change.state === "applied" && change.undoable === 0)
        .length,
      version: documents.some((row) => touched.has(row.number) && canRestore(row)),
      expiresAt: undoable.length > 0 ? task.originals_until : null,
    },
  };
}

/** 动手之前才发现只能查看的，教用户怎么申请权限。 */
const permissionTodo =
  (now: number) =>
  ({ connector, kind, title }: DocumentRow) => {
    const guide = guidesFor([{ connector, kind }]).find(({ id }) => id.endsWith("-permission"));
    return { text: title, guide: guide ? findGuide(guide.id, now) : null };
  };

/** 授权和别的任务占着没有，每次读取时现算，不算进摘要。 */
function toCard(
  db: AssistantDb,
  row: CardRow,
  documents: readonly DocumentRow[],
  context: ViewContext,
): AssistantCard | null {
  const body = cardBody(row);
  if (!body) return null;
  const { id, digest } = row;
  if (body.kind !== "plan" && body.kind !== "extra") return { id, digest, ...body };
  const items = listItems(db, row.task_id, "proposed").filter(({ card_id: card }) => card === id);
  const blocking = [
    ...missingGrants(items, documents, context.accounts),
    ...heldElsewhere(db, row.task_id, items, documents),
  ];
  return { id, digest, ...body, notices: [...blocking, ...body.notices] };
}

/** 做这几项还缺哪些授权，一个账号一条。 */
export function missingGrants(
  items: ReadonlyArray<Pick<ItemRow, "action" | "document">>,
  documents: readonly DocumentRow[],
  accounts: readonly EditingAccount[],
): Array<Extract<AssistantNotice, { kind: "needs-grant" }>> {
  const needed = new Map<string, { account: EditingAccount; kinds: Set<"edit" | "comments"> }>();
  for (const { action, document } of items) {
    const row = documents.find(({ number }) => number === document);
    const account = accounts.find(
      ({ connector, accountId }) => connector === row?.connector && accountId === row.account_id,
    );
    if (!row || !account) continue;
    const isComment = action === "reply" || action === "resolve";
    const kind = isComment ? (row.comment_grant ?? "edit") : "edit";
    if (account[kind].state === "granted") continue;
    const known = needed.get(account.accountId) ?? { account, kinds: new Set() };
    known.kinds.add(kind);
    needed.set(account.accountId, known);
  }
  return [...needed.values()].map(({ account, kinds }) => ({
    kind: "needs-grant",
    connector: account.connector,
    accountId: account.accountId,
    grants: [...new Set([...kinds].flatMap((kind) => account[kind].grants))],
    reviewing: [...kinds].every((kind) => account[kind].state === "pending-review"),
  }));
}

function heldElsewhere(
  db: AssistantDb,
  taskId: string,
  items: ReadonlyArray<Pick<ItemRow, "document">>,
  documents: readonly DocumentRow[],
): AssistantNotice[] {
  const numbers = new Set(items.map(({ document }) => document));
  return documents.flatMap((row): AssistantNotice[] => {
    if (!numbers.has(row.number) || !row.connector || !row.remote_id) return [];
    const holder = lockHolder(db, row.connector, row.remote_id);
    if (holder === null || holder === taskId) return [];
    const threadId = findTask(db, holder)?.thread_id;
    return threadId ? [{ kind: "in-use", document: row.number, threadId }] : [];
  });
}

/** 想退没退成的。原值清掉的只是不能退了。 */
const isNotUndone = ({ state, reason }: ChangeRow) =>
  state === "applied" && reason !== null && reason !== "original-cleared";
