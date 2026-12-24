import { ConnectorError } from "@mcode/shared";
import type { EditPlace } from "#src/connectors/editingData.js";
import type { AssistantDb } from "./database.js";
import { latestMark } from "./documentStore.js";
import { bodyOf, type ChangeRow, listChanges, listSteps, updateChange } from "./ledgerStore.js";
import { markOf } from "./stepBooking.js";

/** 还能逐处退回的：写成了、平台退得了、本机还留着原值。 */
export const isUndoable = (
  { state, undoable, step_id: step }: ChangeRow,
  kept: ReadonlySet<string>,
): boolean => state === "applied" && undoable === 1 && step !== null && kept.has(step);

/**
 * 用户选的几处，连同之后 AI 又写过的同一处：只退先写的，会盖掉后写的。
 * 有一处现在退不了就抛 conflict，界面重新读取。
 */
export function chosenToUndo(
  db: AssistantDb,
  taskId: string,
  changeIds: readonly string[],
  kept: ReadonlySet<string>,
): Set<string> {
  const undoable = new Map(
    listChanges(db, taskId, "applied").flatMap((change) =>
      isUndoable(change, kept) ? [[change.id, change]] : [],
    ),
  );
  if (changeIds.some((id) => !undoable.has(id))) throw new ConnectorError("conflict");
  const chosen = new Set(changeIds);
  const places: Array<{ document: number; place: EditPlace }> = [];
  for (const step of listSteps(db, taskId)) {
    if (step.kind !== "do" || step.first_id !== null) continue;
    for (const { changeId, place, mark } of bodyOf(step)?.places ?? []) {
      if (!changeId || !place || !undoable.has(changeId)) continue;
      const { document } = step;
      const now =
        mark === null
          ? place
          : movedTo(place, latestMark(db, taskId, document, markOf(place, mark)).id);
      if (places.some((one) => one.document === document && covers(one.place, now)))
        chosen.add(changeId);
      if (chosen.has(changeId)) places.push({ document, place: now });
    }
  }
  return chosen;
}

/** 没有选的几处当作这一次已经试过，退回时跳过；停下再接着退也一样。正在写的核对以后可能是写成了，也不能退。 */
export function passOver(
  db: AssistantDb,
  taskId: string,
  chosen: ReadonlySet<string>,
  round: number,
): void {
  for (const { id, state } of listChanges(db, taskId))
    if ((state === "applied" || state === "sending") && !chosen.has(id))
      updateChange(db, id, { undo_round: round });
}

export function movedTo(place: EditPlace, id: string): EditPlace {
  switch (place.kind) {
    case "block":
      return { ...place, blockId: id };
    case "row":
    case "cell":
      return { ...place, rowId: id };
    case "comment":
      return place;
  }
}

/** 后写的一处在先写的一处里面。 */
function covers(earlier: EditPlace, later: EditPlace): boolean {
  if (earlier.kind === "block") return later.kind === "block" && later.blockId === earlier.blockId;
  if (earlier.kind === "comment") return false;
  if (later.kind !== "row" && later.kind !== "cell") return false;
  if (later.gridId !== earlier.gridId || later.rowId !== earlier.rowId) return false;
  return earlier.kind === "row" || later.kind === "row" || later.columnId === earlier.columnId;
}
