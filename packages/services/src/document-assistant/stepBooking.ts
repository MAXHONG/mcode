import type { ConnectorIssue } from "@mcode/shared";
import type { EditPlace, EditPlaceNow } from "#src/connectors/editingData.js";
import { gridRowRules } from "#src/connectors/gridRows.js";
import type { AssistantDb } from "./database.js";
import { latestMark, noteWritten, type PlaceMark, updateDocument } from "./documentStore.js";
import {
  bodyOf,
  type ChangeRow,
  findChange,
  findStep,
  type LedgerPlace,
  listChanges,
  settleChain,
  type StepBody,
  type StepRow,
  updateChange,
  updateStep,
} from "./ledgerStore.js";
import { findTask } from "./taskStore.js";

/** 一处的结果，由核对得出，不凭平台返回的错误码。 */
export type Verdict =
  | { state: "written"; shown: string; place: EditPlace | null; mark: string | null }
  /** 确定没有写进去，平台也说了为什么。 */
  | { state: "refused"; issue: ConnectorIssue }
  /** 确定没有写进去，还可以重新拆一次再写。 */
  | { state: "again" }
  | { state: "unknown"; issue: ConnectorIssue | null };

/** 评论和表格的行、文字块的编号可能相同，分开记。 */
export const COMMENTS = "#comments";

export function markOf(place: EditPlace, mark: string): PlaceMark {
  if (place.kind === "block") return { gridId: "", id: place.blockId, mark };
  if (place.kind === "comment") return { gridId: COMMENTS, id: place.commentId, mark };
  return { gridId: place.gridId, id: place.rowId, mark };
}

/** 写成以后，自己写的那一处是什么样子；没有写成、说不清的为 null。 */
export const notedMark = ({ place, mark, noted }: LedgerPlace): PlaceMark | null =>
  place && mark !== null ? markOf(place, noted ?? mark) : null;

export const commentMark = (id: string, mark: string): PlaceMark => ({
  gridId: COMMENTS,
  id,
  mark,
});

/** 核对完一步，步骤和清单一起记，不留下只记了一半的样子。 */
export function bookStep(
  db: AssistantDb,
  step: StepRow,
  body: StepBody,
  verdicts: readonly Verdict[],
  now: number,
): void {
  const isWritten = verdicts.every(({ state }) => state === "written");
  const places = noteWrites(db, step, body.places, verdicts);
  updateStep(db, step.id, {
    state: isWritten && step.follows ? "half" : "settled",
    outcome: isWritten
      ? "applied"
      : verdicts.some(({ state }) => state === "unknown")
        ? "unknown"
        : "refused",
    issue: issueText(verdicts.find((verdict) => "issue" in verdict)?.issue ?? null),
    settled_at: now,
    body: JSON.stringify({ ...body, places } satisfies StepBody),
  });
  if (step.kind === "restore") {
    bookRestore(db, step, verdicts[0]!, now);
    return;
  }
  // 这一处还有几步没做完，全部写成才算写成。
  if (isWritten && step.follows) return;
  const isOver =
    step.kind === "cleanup" ? verdicts.every(({ state }) => state !== "again") : isWritten;
  if (step.first_id && isOver) settleChain(db, step.first_id);
  const round = findTask(db, step.task_id)?.undo_round ?? 0;
  // 撤掉的是退回做到一半的，就回到“改过”；是写到一半的，就回到还没做。
  const isUndoing = step.kind === "undo" || firstOf(db, step)?.kind === "undo";
  for (const [index, { changeId, after, undoable }] of places.entries())
    if (changeId)
      updateChange(
        db,
        changeId,
        changeColumns(step, verdicts[index]!, { after, undoable, round, isUndoing }, now),
      );
}

/** 没有办法再核对，或用户自己看过了：这一步不再核对，也不再发，没有结果的都算说不清。 */
export function bookGivenUp(db: AssistantDb, step: StepRow, now: number): void {
  const firstId = step.first_id ?? step.id;
  updateStep(db, step.id, { state: "settled", outcome: "unknown", settled_at: now });
  settleChain(db, firstId);
  const places = new Map(bodyOf(step)?.places.map((place) => [place.changeId, place]));
  for (const change of listChanges(db, step.task_id, "sending")) {
    const place = places.get(change.id);
    // 原值清掉以后不知道是哪几处，这一篇里正在写的都算。
    if (places.size > 0 ? !place : change.document !== step.document) continue;
    updateChange(db, change.id, {
      state: "unknown",
      at: now,
      ...(step.kind === "do" ? { step_id: firstId, undoable: Number(place?.undoable ?? 0) } : {}),
    });
  }
}

/** 当时说不清、后来核对出已经写成的几处。其余的不动。 */
export function bookLate(
  db: AssistantDb,
  step: StepRow,
  body: StepBody,
  now: readonly EditPlaceNow[],
  at: number,
): void {
  const verdicts = body.places.map(({ changeId, after, undoable }, index): Verdict | null => {
    const found = now[index]!;
    const change = changeId ? findChange(db, changeId) : null;
    if (found.state !== "as-written" || change?.state !== "unknown") return null;
    const verdict: Verdict = { ...found, state: "written" };
    updateChange(
      db,
      change.id,
      changeColumns(step, verdict, { after, undoable, round: 0, isUndoing: false }, at),
    );
    return verdict;
  });
  const places = noteWrites(db, step, body.places, verdicts);
  const isSettled = places.every(
    ({ changeId }) => !changeId || findChange(db, changeId)?.state !== "unknown",
  );
  updateStep(db, step.id, {
    body: JSON.stringify({ ...body, places } satisfies StepBody),
    ...(isSettled ? { outcome: "applied" } : {}),
  });
}

const firstOf = (db: AssistantDb, { first_id: firstId }: StepRow) =>
  firstId === null ? null : findStep(db, firstId);

type ChangeColumns = Partial<Omit<ChangeRow, "id" | "task_id">>;

function changeColumns(
  { kind, id, first_id: firstId }: StepRow,
  verdict: Verdict,
  place: { after: string | null; undoable: boolean; round: number; isUndoing: boolean },
  now: number,
): ChangeColumns {
  const issue = "issue" in verdict ? issueText(verdict.issue) : null;
  if (kind === "undo") return undoColumns(verdict, issue, place.round, now);
  if (kind === "cleanup") {
    // 撤掉了做到一半的，等于没有写过。
    if (verdict.state === "written") return removedColumns(place.isUndoing);
    return verdict.state === "again" ? {} : { state: "unknown", issue, at: now };
  }
  const stepId = firstId ?? id;
  switch (verdict.state) {
    case "written":
      return {
        state: "applied",
        // 删除、排序、标成已解决没有写进去的内容，不比。
        shown: place.after === null || verdict.shown === place.after ? null : verdict.shown,
        undoable: Number(place.undoable),
        reason: null,
        issue: null,
        step_id: stepId,
        at: now,
      };
    case "again":
      // 一串的后几步没有写成时，前面建好的还在，先撤掉才能重来。
      return firstId ? {} : { state: "ready" };
    case "refused":
      return firstId ? { issue } : { state: "not-applied", reason: "refused", issue, at: now };
    case "unknown":
      return {
        issue,
        step_id: stepId,
        undoable: Number(place.undoable),
        ...(firstId ? {} : { state: "unknown", at: now }),
      };
  }
}

export const removedColumns = (isUndoing: boolean): ChangeColumns =>
  isUndoing ? { state: "applied", undoing: 0 } : { state: "ready", issue: null, at: null };

/** 没有退成的仍然是“改过”，写明原因，可以再点一次。 */
function undoColumns(
  verdict: Verdict,
  issue: string | null,
  round: number,
  now: number,
): ChangeColumns {
  switch (verdict.state) {
    case "written":
      return { state: "undone", undoing: 0, undo_round: round, reason: null, issue: null, at: now };
    case "again":
      return { state: "applied", undoing: 0 };
    case "refused":
      return { state: "applied", undoing: 0, undo_round: round, reason: "refused", issue };
    case "unknown":
      return { state: "unknown", undoing: 1, issue, at: now };
  }
}

/** 写成的几处换成写完以后的位置和摘要，并记下是自己写的，之后不能当成别人改的。 */
function noteWrites(
  db: AssistantDb,
  { task_id: taskId, document }: StepRow,
  places: readonly LedgerPlace[],
  verdicts: ReadonlyArray<Verdict | null>,
): LedgerPlace[] {
  const written = places.map((place, index): LedgerPlace => {
    const verdict = verdicts[index];
    if (verdict?.state !== "written") return place;
    return { ...place, place: verdict.place ?? place.place, mark: verdict.mark };
  });
  const isNew = (index: number) => verdicts[index]?.state === "written";
  /** 同一行里一起写成的几列。 */
  const columns = new Map<string, Set<string>>();
  for (const [index, { place, seen }] of written.entries())
    if (isNew(index) && place?.kind === "cell") {
      const key = rowKey(seen);
      columns.set(key, (columns.get(key) ?? new Set()).add(place.columnId));
    }
  // 一行分几步写、一步里写几格时，seen 都是同一份，要接着上一次记的往下记；先都读出来再记。
  const before = places.map(({ seen }, index) =>
    isNew(index) && seen ? latestMark(db, taskId, document, seen) : null,
  );
  return written.map((one, index): LedgerPlace => {
    const from = before[index];
    const { place, mark, seen } = one;
    if (!from || !place || mark === null) return one;
    const own = place.kind === "cell" ? columns.get(rowKey(seen)) : undefined;
    const noted = own ? gridRowRules.written(from.mark, mark, own) : mark;
    noteWritten(db, taskId, document, from, markOf(place, noted));
    return { ...one, seen: from, ...(noted === mark ? {} : { noted }) };
  });
}

const rowKey = (seen: PlaceMark | null) => JSON.stringify(seen);

/** 整篇退回成了，这一篇里改过的都算退回了；说不清的，请用户看过再说。 */
function bookRestore(db: AssistantDb, step: StepRow, verdict: Verdict, now: number): void {
  updateDocument(db, step.task_id, step.document, { restore: "tried" });
  for (const change of listChanges(db, step.task_id)) {
    const isTouched = change.state === "applied" || change.state === "unknown";
    if (change.document !== step.document || !isTouched) continue;
    if (verdict.state === "written")
      updateChange(db, change.id, {
        state: "undone",
        undoing: 0,
        reason: null,
        issue: null,
        at: now,
      });
    else if (verdict.state === "unknown")
      updateChange(db, change.id, { state: "unknown", undoing: 1, at: now });
    else if (change.state === "applied")
      updateChange(db, change.id, { reason: "refused", at: now });
  }
}

export const issueText = (issue: ConnectorIssue | null): string | null =>
  issue && JSON.stringify(issue);
