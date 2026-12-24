import type { EditStep, PreparedChange } from "#src/connectors/editingData.js";
import { consentFor } from "./consent.js";
import type { OpenDocument } from "./documentBook.js";
import type { PlaceMark } from "./documentStore.js";
import {
  bodyOf,
  type LedgerPlace,
  settleChain,
  type StepKind,
  type StepRow,
  toSentStep,
  updateChange,
} from "./ledgerStore.js";
import { issueText, notedMark, removedColumns, type Verdict } from "./stepBooking.js";
import { sendStep, type StepOutcome } from "./stepWriter.js";
import type { TaskSession } from "./taskSession.js";
import { DocumentFailed } from "./taskStop.js";

/** 一处要几次请求才做得完的几步放在一起，其余的各自一组。 */
export function chainsOf({ steps }: PreparedChange): EditStep[][] {
  const chains: EditStep[][] = [];
  for (const step of steps)
    if (step.followsPrevious && chains.length > 0) chains.at(-1)!.push(step);
    else chains.push([step]);
  return chains;
}

interface ChainOrder {
  kind: Exclude<StepKind, "cleanup">;
  document: OpenDocument;
  itemId: string | null;
  steps: readonly EditStep[];
  /** 步骤里的一处是清单里的哪一行，和写之前的摘要。 */
  placeOf(place: EditStep["places"][number]): Pick<LedgerPlace, "changeId" | "seen">;
}

/** 按顺序做一串，返回没有写成、还可以重新拆一次的几行。做到一半没有写成的，把已经建好的撤掉。 */
export async function sendChain(session: TaskSession, order: ChainOrder): Promise<string[]> {
  const { kind, document, itemId, steps } = order;
  const consented = consentFor({ kind, itemId, document: document.number });
  let first: StepRow | null = null;
  let receipt: string | null = null;
  /** 前面几步写成的样子：新加的一行没有写之前的样子，后一步接着改它。 */
  const written = new Map<string | null, PlaceMark | null>();
  for (const [index, step] of steps.entries()) {
    const places = step.places.map((place) => {
      const { changeId, seen } = order.placeOf(place);
      return { ...place, mark: null, changeId, seen: seen ?? written.get(changeId) ?? null };
    });
    const outcome: StepOutcome = await sendStep(session, {
      kind,
      document,
      itemId,
      step,
      places,
      chain: first && { firstId: first.id, receipt },
      follows: index < steps.length - 1,
      consented,
    });
    const isWritten =
      outcome.state === "settled" && outcome.verdicts.every(({ state }) => state === "written");
    if (isWritten) {
      first ??= outcome.step;
      const body = bodyOf(outcome.step);
      receipt = body?.receipt ?? null;
      for (const place of body?.places ?? []) written.set(place.changeId, notedMark(place));
      continue;
    }
    const again = places.flatMap(({ changeId }, place) =>
      changeId && canRetry(outcome, place) ? [changeId] : [],
    );
    if (first && kind !== "restore") await leaveHalfDone(session, document, first, outcome, places);
    if (outcome.state === "document-failed") throw new DocumentFailed(outcome.error);
    return again;
  }
  return [];
}

const canRetry = (outcome: StepOutcome, place: number) =>
  outcome.state === "conflict" ||
  (outcome.state === "settled" && outcome.verdicts[place]?.state === "again");

/** 后一步没有写成：撤掉前面建好的，记下原因；可以重试的回到做这一串之前的样子。 */
async function leaveHalfDone(
  session: TaskSession,
  document: OpenDocument,
  first: StepRow,
  outcome: StepOutcome,
  places: ReadonlyArray<{ changeId: string | null }>,
): Promise<void> {
  const isRemoved = await removeHalfDone(session, document, first);
  if (!isRemoved || places.every((_, place) => canRetry(outcome, place))) return;
  const refused: Verdict | undefined =
    outcome.state === "settled"
      ? outcome.verdicts.find(({ state }) => state === "refused")
      : undefined;
  const issue = refused?.state === "refused" ? refused.issue : null;
  await session.save((db, task) => {
    const failed = { reason: "refused", issue: issueText(issue) } as const;
    for (const { changeId } of places)
      if (changeId)
        updateChange(
          db,
          changeId,
          first.kind === "undo"
            ? { ...failed, undo_round: task.undo_round }
            : { ...failed, state: "not-applied", at: Date.now() },
        );
  });
}

/** 撤掉一串里已经做好的：只把第一步交给连接器。返回有没有撤干净；没有撤干净的记成不确定。 */
export async function removeHalfDone(
  session: TaskSession,
  document: OpenDocument,
  first: StepRow,
): Promise<boolean> {
  const { account, ref } = document.online!;
  const body = bodyOf(first);
  const sent = body && toSentStep(first.needs_grant, body);
  const prepared = sent
    ? await session.parts.editing.prepareUndo(account, ref, sent, session.hard)
    : { steps: [], skipped: [] };
  for (const [index, step] of prepared.steps.entries()) {
    const places = step.places.map((place) => {
      const written = body?.places[place.item];
      return {
        ...place,
        mark: null,
        changeId: written?.changeId ?? null,
        // 撤掉以后还要重新写，不能把自己撤的当成别人改的。
        seen: written ? notedMark(written) : null,
      };
    });
    const outcome = await sendStep(session, {
      kind: "cleanup",
      document,
      itemId: first.item_id,
      step,
      places,
      chain: { firstId: first.id, receipt: null },
      follows: index < prepared.steps.length - 1,
      consented: consentFor({ kind: "cleanup", itemId: null, document: document.number }),
    });
    const isWritten =
      outcome.state === "settled" && outcome.verdicts.every(({ state }) => state === "written");
    if (!isWritten) return leaveUnknown(session, first);
  }
  if (prepared.steps.length > 0) return true;
  // 已经不在了，不用撤。
  const isGone =
    prepared.skipped.length > 0 && prepared.skipped.every(({ reason }) => reason === "unchanged");
  if (!isGone) return leaveUnknown(session, first);
  await session.save((db) => {
    settleChain(db, first.id);
    for (const { changeId } of body?.places ?? [])
      if (changeId) updateChange(db, changeId, removedColumns(first.kind === "undo"));
  });
  return true;
}

async function leaveUnknown(session: TaskSession, first: StepRow): Promise<false> {
  await session.save((db) => {
    settleChain(db, first.id);
    for (const { changeId } of bodyOf(first)?.places ?? [])
      if (changeId)
        updateChange(db, changeId, { state: "unknown", step_id: first.id, at: Date.now() });
  });
  return false;
}
