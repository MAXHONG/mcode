import type { AssistantMessage } from "@mcode/shared";
import type { ChangePlanner } from "./changePlanner.js";
import type { AssistantDb } from "./database.js";
import type { DocumentAccess } from "./documentAccess.js";
import type { DocumentReading } from "./documentReading.js";
import { canRestore, type DocumentRow, listDocuments, type PlaceMark } from "./documentStore.js";
import { locateRow } from "./gridSnapshot.js";
import { followLaterWrites } from "./laterWrites.js";
import {
  bodyOf,
  type ChangeRow,
  findStep,
  type LedgerPlace,
  listChanges,
  undoableSteps,
} from "./ledgerStore.js";
import { markOf } from "./stepBooking.js";
import type { TaskSession } from "./taskSession.js";
import { listTasks } from "./taskStore.js";
import { ToolInputError } from "./toolInput.js";
import type { ToolInput } from "./toolSchemas.js";
import { isUndoable } from "./undoChoice.js";

/** 改过的一处，和它现在的位置、摘要；用户自己说写成了的，不知道在哪里。 */
interface Written {
  change: ChangeRow;
  now: PlaceMark | null;
}

interface Target {
  taskId: string;
  documents: DocumentRow[];
  written: Written[];
}

/** 用户打字说要撤销：找出退哪一次、哪几处，由界面给按钮，用户点了才退。这里什么都不写。 */
export async function suggestUndo(
  session: TaskSession,
  tools: { access: DocumentAccess; reading: DocumentReading; planner: ChangePlanner },
  input: ToolInput<"suggest_undo">,
): Promise<NonNullable<AssistantMessage["undo"]>> {
  const target = await session.read((db, task) => lastUndoable(db, task.thread_id));
  if (!target)
    throw new ToolInputError(await session.read((db, task) => nothingToUndo(db, task.thread_id)));
  const { taskId, written } = target;
  const { document: label, only, rows, paragraphs } = input;
  if (label === undefined && (rows || paragraphs))
    throw new ToolInputError("只退其中几处时，用 document 写明是哪一篇。");
  let chosen = written.filter(({ change }) => !only || change.action === only);
  if (label !== undefined) {
    const document = await tools.planner.target(label);
    const { account, ref } = document.online ?? {};
    const here = target.documents.find(
      (row) => row.connector === account?.connector && row.remote_id === ref?.remoteId,
    );
    chosen = chosen.filter(({ change }) => change.document === here?.number);
    if (rows || paragraphs) {
      const isWanted = await matcherOf(tools, document, input);
      chosen = chosen.filter(({ now }) => now !== null && isWanted(now));
    }
  }
  if (chosen.length === written.length) return { taskId, changeIds: null, places: written.length };
  const ids = chosen.map(({ change }) => change.id);
  if (ids.length === 0)
    throw new ToolInputError(
      "这几处不是上一次改的，或者之后又被别人改过。重新读一遍，用现在的行号、段落编号；还不行就不写 rows、paragraphs，让用户在“逐处查看”里自己选。",
    );
  return { taskId, changeIds: ids, places: ids.length };
}

async function matcherOf(
  { reading, planner }: { reading: DocumentReading; planner: ChangePlanner },
  document: Awaited<ReturnType<ChangePlanner["target"]>>,
  { sheet, rows, paragraphs }: ToolInput<"suggest_undo">,
): Promise<(now: PlaceMark) => boolean> {
  if (rows) {
    const snapshot = await reading.grid(document, sheet ?? null);
    const wanted = new Set(planner.rowsOf(document, snapshot, rows).map(({ row }) => row.rowId));
    return (now) =>
      now.gridId === snapshot.grid.id && wanted.has(locateRow(snapshot.rows, now)?.row.rowId ?? "");
  }
  if (!paragraphs) return () => true;
  const { blocks } = await reading.text(document);
  const wanted = new Set(
    planner
      .blocksOf(document, blocks, paragraphs)
      .map(({ block }) => `${block.blockId} ${block.mark}`),
  );
  return ({ gridId, id, mark }) => gridId === "" && wanted.has(`${id} ${mark}`);
}

/** 这段对话里最近一次还有能逐处退回的。 */
function lastUndoable(db: AssistantDb, threadId: string): Target | null {
  for (const { id: taskId } of listTasks(db, threadId).reverse()) {
    const kept = undoableSteps(db, taskId);
    const changes = listChanges(db, taskId, "applied").filter((change) => isUndoable(change, kept));
    if (changes.length === 0) continue;
    const placeNow = placeFinder(db);
    return {
      taskId,
      documents: listDocuments(db, taskId),
      written: changes.map((change) => ({ change, now: placeNow(change) })),
    };
  }
  return null;
}

/** 写完以后那一行可能又被 AI 自己写过别的格子，跟到现在的样子。 */
function placeFinder(db: AssistantDb): (change: ChangeRow) => PlaceMark | null {
  type Found = {
    follow: (from: LedgerPlace) => LedgerPlace;
    places: Map<string | null, LedgerPlace>;
  };
  const steps = new Map<string, Found | null>();
  const load = (stepId: string): Found | null => {
    const step = findStep(db, stepId);
    if (!step) return null;
    const places = (bodyOf(step)?.places ?? []).map((place) => [place.changeId, place] as const);
    return { follow: followLaterWrites(db, step), places: new Map(places) };
  };
  return ({ id, step_id: stepId }) => {
    if (!steps.has(stepId!)) steps.set(stepId!, load(stepId!));
    const step = steps.get(stepId!);
    const written = step?.places.get(id);
    if (!step || !written) return null;
    const { place, mark } = step.follow(written);
    return place && mark !== null ? markOf(place, mark) : null;
  };
}

function nothingToUndo(db: AssistantDb, threadId: string): string {
  const isRestorable = listTasks(db, threadId).some(({ id }) => {
    const changed = new Set(listChanges(db, id, "applied").map(({ document }) => document));
    return listDocuments(db, id).some((row) => changed.has(row.number) && canRestore(row));
  });
  return isRestorable
    ? "没有能逐处退回的改动。告诉用户可以点上一次结果下面的“整篇退回”，会连同别人后来改的一起退掉。"
    : "没有能退回的改动：还没有改过，已经退过，或者本机的原值已经清除。照实告诉用户；还想改回去的，可以重新列计划。";
}
