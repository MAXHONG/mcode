import { type AssistantSkipReason, connectorErrorCode } from "@mcode/shared";
import type { PreparedChange } from "#src/connectors/editingData.js";
import type { AssistantDb } from "./database.js";
import { DocumentAccess } from "./documentAccess.js";
import type { OpenDocument } from "./documentBook.js";
import { type DocumentRow, latestMark, listDocuments, updateDocument } from "./documentStore.js";
import { postRestoreCard } from "./extraCards.js";
import { followLaterWrites } from "./laterWrites.js";
import {
  bodyOf,
  type ChangeRow,
  findStep,
  type LedgerPlace,
  listChanges,
  listSteps,
  type StepRow,
  toSentStep,
  updateChange,
} from "./ledgerStore.js";
import { issueText, markOf, notedMark } from "./stepBooking.js";
import { chainsOf, sendChain } from "./stepChain.js";
import { listItems } from "./planStore.js";
import { restingState } from "./standingPlan.js";
import { settleSteps } from "./stepSettler.js";
import type { TaskSession } from "./taskSession.js";
import { DocumentFailed, toWriteFailure } from "./taskStop.js";
import { movedTo } from "./undoChoice.js";

/** 有一处变了，整步就没有发出：剩下的重新拆，同一处最多试三次。 */
const MAX_TRIES = 3;

/** 把改过的写回原值，或整篇退回到动手之前的版本。没有退成的仍然是“改过”，写明原因，可以再点一次。 */
export async function runUndoStage(session: TaskSession): Promise<void> {
  const { taskId } = session;
  await settleSteps(session, { mayResend: true });
  const way = await session.read((_db, task) => task.undoing);
  const changed = way === "version" ? await restoreDocuments(session) : new Map();
  if (way !== "version") await undoSteps(session);
  await session.save((db, task) => {
    const now = Date.now();
    if (changed.size > 0) {
      const documents = listDocuments(db, task.id).filter(({ number }) => changed.has(number));
      postRestoreCard(db, task.id, documents, { others: changed, again: true }, now);
      const asking = { state: "waiting", state_before_card: "done", undoing: null } as const;
      return session.leave(db, task, asking, now);
    }
    // 退之前正在写、核对以后确定没有写成的：计划已经不算数了，不会再做。
    const dropped = new Set(
      listItems(db, taskId).flatMap(({ id, state }) => (state === "void" ? [id] : [])),
    );
    for (const { id, item_id: itemId } of listChanges(db, taskId, "ready"))
      if (itemId !== null && dropped.has(itemId))
        updateChange(db, id, { state: "skipped", reason: "not-reached", at: now });
    session.leave(
      db,
      task,
      { state: restingState(db, taskId), undoing: null, finished_at: now },
      now,
    );
  });
}

/** 清单里的一处，和写它的那一步里的位置。 */
interface WrittenPlace {
  change: ChangeRow;
  place: LedgerPlace;
}

/** 从最后一步往前退：后面写的盖在前面写的上面。 */
async function undoSteps(session: TaskSession): Promise<void> {
  const { taskId } = session;
  const access = new DocumentAccess(session);
  const tries = new Map<string, number>();
  const steps = await session.read((db) =>
    listSteps(db, taskId).flatMap(({ id, kind, first_id: firstId }) =>
      kind === "do" && firstId === null ? [id] : [],
    ),
  );
  for (const stepId of steps.reverse())
    for (;;) {
      await session.checkpoint();
      const step = await session.read((db) => findStep(db, stepId));
      const places = step
        ? await session.read((db, task) => placesToUndo(db, step, task.undo_round))
        : [];
      if (!step || places.length === 0) break;
      let again: readonly string[];
      try {
        again = await undoStep(session, await access.toWrite(step.document), step, places);
      } catch (error) {
        if (!(error instanceof DocumentFailed)) throw error;
        await leaveDocument(session, step.document, error);
        break;
      }
      const failed = again.filter((id) => {
        const count = (tries.get(id) ?? 0) + 1;
        tries.set(id, count);
        return count >= MAX_TRIES;
      });
      if (failed.length > 0) await leaveApplied(session, failed, "changed-by-others");
    }
  const fixed = await session.read((db, { undo_round: round }) =>
    listChanges(db, taskId, "applied").flatMap(({ id, undoable, undo_round: tried }) =>
      undoable === 0 && tried !== round ? [id] : [],
    ),
  );
  await leaveApplied(session, fixed, "not-undoable");
}

/** 返回没有发出、还可以再拆一次的几处。 */
async function undoStep(
  session: TaskSession,
  document: OpenDocument,
  step: StepRow,
  places: readonly WrittenPlace[],
): Promise<readonly string[]> {
  const { account, ref } = document.online!;
  const sent = toSentStep(step.needs_grant, {
    ...bodyOf(step)!,
    places: places.map(({ place }) => place),
  });
  let prepared: PreparedChange;
  try {
    prepared = await session.parts.editing.prepareUndo(account, ref, sent, session.soft);
  } catch (error) {
    if (connectorErrorCode(error) === "conflict") return places.map(({ change }) => change.id);
    throw toWriteFailure(error, document.title);
  }
  const { undo_round: round } = await session.read((_db, task) => task);
  if (prepared.skipped.length > 0)
    await session.save((db) => {
      const at = Date.now();
      for (const { item, reason } of prepared.skipped)
        updateChange(
          db,
          places[item]!.change.id,
          // 已经是原来的样子，等于退好了。
          reason === "unchanged"
            ? { state: "undone", undo_round: round, reason: null, issue: null, at }
            : { reason, issue: null, undo_round: round },
        );
    });
  const again: string[] = [];
  for (const steps of chainsOf(prepared)) {
    const left = await sendChain(session, {
      kind: "undo",
      document,
      itemId: step.item_id,
      steps,
      placeOf: ({ item }) => ({
        changeId: places[item]!.change.id,
        seen: notedMark(places[item]!.place),
      }),
    });
    again.push(...left);
  }
  return again;
}

/** 这一步写成了、之后没有退过，也没有在这一次里试过或跳过的。位置和摘要换成现在的：后面可能又写过同一处。 */
function placesToUndo(db: AssistantDb, step: StepRow, round: number): WrittenPlace[] {
  const { task_id: taskId, document } = step;
  const changes = new Map(
    listChanges(db, taskId, "applied")
      .filter((change) => change.step_id === step.id && change.undoable === 1)
      .filter((change) => change.undo_round !== round)
      .map((change) => [change.id, change]),
  );
  let follow: ((from: LedgerPlace) => LedgerPlace) | null = null;
  return (bodyOf(step)?.places ?? []).flatMap((place) => {
    const change = place.changeId ? changes.get(place.changeId) : undefined;
    if (!change) return [];
    if (!place.place || place.mark === null) return [{ change, place }];
    if (place.place.kind === "cell") {
      const now = (follow ??= followLaterWrites(db, step))(place);
      const moved = now.place?.kind === "cell" ? now.place.rowId : place.place.rowId;
      const { mark, noted } = now;
      return [{ change, place: { ...place, place: movedTo(place.place, moved), mark, noted } }];
    }
    // 整段、整行的不跟到别的任务里：退回时会把后来写的一起盖掉。
    const { id, mark } = latestMark(db, taskId, document, markOf(place.place, place.mark));
    return [{ change, place: { ...place, place: movedTo(place.place, id), mark } }];
  });
}

function leaveApplied(
  session: TaskSession,
  changeIds: readonly string[],
  reason: AssistantSkipReason,
): Promise<void> {
  return session.save((db, task) => {
    for (const id of changeIds) updateChange(db, id, { reason, undo_round: task.undo_round });
  });
}

/** 这一篇打不开、不让改：其中没有退的都留着，写明原因，接着退别的。 */
function leaveDocument(
  session: TaskSession,
  document: number,
  { issue }: DocumentFailed,
): Promise<void> {
  return session.save((db, task) => {
    for (const change of listChanges(db, task.id, "applied"))
      if (change.document === document && change.undoable === 1)
        updateChange(db, change.id, {
          reason: "refused",
          issue: issueText(issue.toIssue()),
          undo_round: task.undo_round,
        });
  });
}

/** 返回用户勾过以后又有别人改过（或查不到）的几篇：没有退，要重新问。 */
async function restoreDocuments(session: TaskSession): Promise<Map<number, boolean | null>> {
  const changed = new Map<number, boolean | null>();
  const access = new DocumentAccess(session);
  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    const waiting = await session.read((db, task) =>
      listDocuments(db, task.id).filter(({ restore }) => restore === "approved"),
    );
    for (const row of waiting) {
      await session.checkpoint();
      try {
        const others = await restore(session, await access.toWrite(row.number), row);
        if (others !== undefined) {
          changed.set(row.number, others);
          await session.save((db) =>
            updateDocument(db, session.taskId, row.number, { restore: null }),
          );
        }
      } catch (error) {
        if (!(error instanceof DocumentFailed)) throw error;
        await leaveDocument(session, row.number, error);
        await noteTried(session, row.number);
      }
    }
  }
  // 三次都没有发出，或者平台没有给出能退的步骤。
  await session.save((db, task) => {
    for (const { number, restore: state } of listDocuments(db, task.id)) {
      if (state !== "approved") continue;
      updateDocument(db, task.id, number, { restore: "tried" });
      for (const change of listChanges(db, task.id, "applied"))
        if (change.document === number) updateChange(db, change.id, { reason: "not-undoable" });
    }
  });
  return changed;
}

/**
 * 返回值不是 undefined 时没有退：勾的时候写着没有别人改过，现在有了，或查不到。先准备好再查：准备以后又有人改的，
 * 发出之前比对得出来。
 */
async function restore(
  session: TaskSession,
  document: OpenDocument,
  { version_id: versionId, others_agreed: agreed }: DocumentRow,
): Promise<boolean | null | undefined> {
  const { account, ref } = document.online!;
  const { editing } = session.parts;
  let prepared: PreparedChange;
  try {
    prepared = await editing.prepareRestore(account, ref, versionId!, session.soft);
    if (agreed === 0) {
      const { others } = await editing.changesSince(account, ref, versionId!, session.soft);
      if (others !== false) return others;
    }
  } catch (error) {
    if (connectorErrorCode(error) === "conflict") return;
    throw toWriteFailure(error, document.title);
  }
  for (const steps of chainsOf(prepared))
    await sendChain(session, {
      kind: "restore",
      document,
      itemId: null,
      steps,
      placeOf: () => ({ changeId: null, seen: null }),
    });
}

const noteTried = (session: TaskSession, document: number): Promise<void> =>
  session.save((db, task) => updateDocument(db, task.id, document, { restore: "tried" }));
