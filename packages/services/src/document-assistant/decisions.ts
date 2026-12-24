import { ConnectorError } from "@mcode/shared";
import type { EditingAccount } from "#src/connectors/editing.js";
import type { AssistantDb } from "./database.js";
import { remoteOf } from "./documentAccess.js";
import { type DocumentRow, listDocuments, updateDocument } from "./documentStore.js";
import { postExtraCard, versionChoice } from "./extraCards.js";
import { approveItem, declineItem } from "./itemApproval.js";
import { listChanges, skipReady, updateChange } from "./ledgerStore.js";
import {
  acceptedOf,
  asideOf,
  type CardRow,
  type CardBody,
  cardBody,
  decideCard,
  type ItemRow,
  listItems,
  updateItem,
  voidCards,
  voidItems,
} from "./planStore.js";
import { findAccount } from "./readingGrant.js";
import { skipIncompleteRows } from "./rowOrder.js";
import { noteUse } from "./settingsStore.js";
import { replacePlan, restingState } from "./standingPlan.js";
import { leaveTask, lockDocuments, originalsUntil, type TaskRow, updateTask } from "./taskStore.js";
import { missingGrants } from "./taskView.js";

/** work 要接着做；asked 又出了一张卡片；over 结束了，或回到原来的样子。 */
export type Decided = "work" | "asked" | "over";

interface Decision {
  db: AssistantDb;
  task: TaskRow;
  card: CardRow;
  accepted: readonly string[];
  accounts: readonly EditingAccount[];
  now: number;
}

/** 同一张卡片只认第一次：重复点的返回 true，内容不同的抛 conflict。 */
export function isRepeated(card: CardRow, accepted: readonly string[]): boolean {
  if (card.state !== "decided") return false;
  const before = [...acceptedOf(card)].sort();
  const now = [...accepted].sort();
  if (before.length === now.length && before.every((id, index) => id === now[index])) return true;
  throw new ConnectorError("conflict");
}

/** 用户在卡片上点了按钮，在一个事务里生效。做不了的抛错，卡片留着。 */
export function decide(decision: Decision): Decided {
  const { db, card, accepted } = decision;
  const body = cardBody(card);
  if (!body) throw new ConnectorError("conflict");
  decideCard(db, card.id, accepted);
  switch (body.kind) {
    case "plan":
      return decidePlan(decision, body);
    case "extra":
      return decideExtra(decision);
    case "no-version":
      return decideVersions(decision, body);
    case "restore":
      return decideRestore(decision, body);
    case "grant":
      return decideGrant(decision, body);
    case "question":
      throw new ConnectorError("conflict");
  }
}

function decidePlan(decision: Decision, { note }: Extract<CardBody, { kind: "plan" }>): Decided {
  const { db, task, card, accepted, now } = decision;
  const items = itemsOf(decision);
  if (accepted.length === 0) {
    for (const { id } of items) updateItem(db, id, { state: "declined", places: null });
    // 不要的只是这份新计划：原来那份还没做完、还有卡片等着的，回到那里。
    const state = restingState(db, task.id);
    const declined = Number(state === "done");
    leaveTask(db, task.id, { state, talking: 0, declined, finished_at: now }, now);
    return state === "done" ? "over" : "asked";
  }
  // 界面不会漏；漏了说明请求不对，不能当成用户不同意。
  if (items.some(({ id, danger }) => danger === null && !accepted.includes(id)))
    throw new ConnectorError("invalid-request");
  replacePlan(db, task.id, card.id, now);
  approve(decision, items);
  const { todos, unhandled } = asideOf(card);
  updateTask(
    db,
    task.id,
    { plan_note: note, todos: JSON.stringify(todos), unhandled: JSON.stringify(unhandled) },
    now,
  );
  return "work";
}

function decideExtra(decision: Decision): Decided {
  const { db, task, accepted, now } = decision;
  const items = itemsOf(decision);
  if (accepted.length > 0) {
    approve(decision, items);
    return "work";
  }
  for (const item of items) declineItem(db, item, now);
  // 同一行里跟着这些内容的别的格子，也不改了。
  for (const item of listItems(db, task.id, "approved")) skipIncompleteRows(db, item, now);
  leaveTask(
    db,
    task.id,
    { state: "done", originals_until: originalsUntil(now), finished_at: now },
    now,
  );
  return "over";
}

function approve(decision: Decision, items: readonly ItemRow[]): void {
  const { db, task, accepted, accounts, now } = decision;
  const chosen = items.filter(({ id }) => accepted.includes(id));
  const documents = listDocuments(db, task.id);
  if (missingGrants(chosen, documents, accounts).length > 0)
    throw new ConnectorError("permission-missing");
  for (const item of items)
    if (accepted.includes(item.id)) approveItem(db, item, now, now);
    else declineItem(db, item, now);
  startWork(db, task, documents, now);
  for (const { document } of chosen) {
    const account = remoteOf(documents.find(({ number }) => number === document)!)?.account;
    if (account) noteUse(db, account, task.provider_id);
  }
}

function decideVersions(
  { db, task, accepted, now }: Decision,
  { documents: asked }: Extract<CardBody, { kind: "no-version" }>,
): Decided {
  requireKnown(accepted, asked);
  const documents = listDocuments(db, task.id);
  for (const { document } of asked) {
    if (accepted.includes(versionChoice(document))) {
      updateDocument(db, task.id, document, { version_state: "waived" });
      continue;
    }
    for (const change of listChanges(db, task.id, "ready"))
      if (change.document === document)
        updateChange(db, change.id, { state: "skipped", reason: "declined", at: now });
  }
  if (accepted.length > 0) {
    startWork(db, task, documents, now);
    return "work";
  }
  if (postExtraCard(db, task.id, now)) {
    updateTask(db, task.id, {}, now);
    return "asked";
  }
  leaveTask(
    db,
    task.id,
    { state: "done", originals_until: originalsUntil(now), finished_at: now },
    now,
  );
  return "over";
}

function decideRestore(
  { db, task, accepted, accounts, now }: Decision,
  { documents: asked }: Extract<CardBody, { kind: "restore" }>,
): Decided {
  requireKnown(accepted, asked);
  if (accepted.length === 0) {
    closeRestore(db, task, now);
    return "over";
  }
  const documents = listDocuments(db, task.id);
  const chosen = documents.filter(({ number }) => accepted.includes(versionChoice(number)));
  const work = chosen.map(({ number }) => ({ action: "set-text" as const, document: number }));
  if (missingGrants(work, documents, accounts).length > 0)
    throw new ConnectorError("permission-missing");
  for (const { number } of chosen) {
    const isAgreed = asked.some(({ document, others }) => document === number && others !== false);
    updateDocument(db, task.id, number, {
      restore: "approved",
      others_agreed: Number(isAgreed),
    });
  }
  beginUndo(db, task, { way: "version", isPartial: false }, chosen, now);
  return "work";
}

function decideGrant(
  { db, task, accepted, accounts, now }: Decision,
  { connector, accountId, grants, documents }: Extract<CardBody, { kind: "grant" }>,
): Decided {
  requireKnown(
    accepted,
    grants.map((id) => ({ id })),
  );
  const account = findAccount(accounts, { connector, accountId });
  const isHeld = (grant: string) =>
    documents
      ? account?.reading.some(({ id, state }) => id === grant && state === "granted")
      : account?.comments.state === "granted";
  if (!accepted.every(isHeld)) throw new ConnectorError("permission-missing");
  const declined = documents ? {} : { comments_declined: Number(accepted.length === 0) };
  updateTask(db, task.id, { state: "reading", ...declined }, now);
  return "work";
}

function itemsOf({ db, task, card, accepted }: Decision): ItemRow[] {
  const items = listItems(db, task.id, "proposed").filter(({ card_id: id }) => id === card.id);
  requireKnown(accepted, items);
  return items;
}

function requireKnown(accepted: readonly string[], choices: ReadonlyArray<{ id: string }>): void {
  const known = new Set(choices.map(({ id }) => id));
  if (!accepted.every((id) => known.has(id))) throw new ConnectorError("conflict");
}

/** 占住接下来要改的几篇；别的任务正在改时抛 busy。 */
export function startWork(
  db: AssistantDb,
  task: Pick<TaskRow, "id">,
  documents: readonly DocumentRow[],
  now: number,
): void {
  const numbers = new Set(listChanges(db, task.id, "ready").map(({ document }) => document));
  lockAll(
    db,
    task.id,
    documents.filter(({ number }) => numbers.has(number)),
  );
  updateTask(
    db,
    task.id,
    {
      state: "running",
      talking: 0,
      stop: null,
      finished_at: null,
      running_at: now,
      originals_until: originalsUntil(now),
    },
    now,
  );
}

/** 开始退回。只退其中几处的，没做完的留着，退完回到原来的地方；整个退回的，还没做的不做了，原来的计划作废。 */
export function beginUndo(
  db: AssistantDb,
  task: TaskRow,
  { way, isPartial }: { way: "values" | "version"; isPartial: boolean },
  documents: readonly DocumentRow[],
  now: number,
): void {
  lockAll(db, task.id, documents);
  if (!isPartial) {
    skipReady(db, task.id, "not-reached", now);
    voidCards(db, task.id);
    voidItems(db, task.id);
  }
  updateTask(
    db,
    task.id,
    {
      state: "running",
      undoing: way,
      undo_round: task.undo_round + 1,
      running_at: now,
      state_before_card: null,
      note: null,
      ...(isPartial ? {} : { stop: null, talking: 0 }),
      finished_at: null,
      worked_ms: 0,
    },
    now,
  );
}

export function lockAll(db: AssistantDb, taskId: string, documents: readonly DocumentRow[]): void {
  lockDocuments(
    db,
    taskId,
    documents.flatMap((row) => {
      const remote = remoteOf(row);
      return remote ? [{ connector: remote.account.connector, remoteId: remote.ref.remoteId }] : [];
    }),
  );
}

/** 整篇退回的卡片都不勾：回到出卡片之前的样子。 */
export function closeRestore(db: AssistantDb, task: TaskRow, now: number): void {
  const state = task.state_before_card ?? "done";
  const { finished_at: finishedAt } = task;
  updateTask(db, task.id, { state, state_before_card: null, finished_at: finishedAt ?? now }, now);
}
