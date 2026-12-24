import type { AssistantChange, ConnectorIssue, EditSpot } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { readJson } from "./jsonColumns.js";
import {
  type ChangeRow,
  listChanges,
  listDocumentChanges,
  listItemChanges,
  undoableSteps,
} from "./ledgerStore.js";
import { findItem, type ItemRow, type PlannedPlace, placesOf } from "./planStore.js";
import { isUndoable } from "./undoChoice.js";

const MAX_DOCUMENT_CHANGES = 500;

type Query = { taskId: string } | { itemId: string } | { libraryId: string };

/** 界面看到的逐处清单。计划里的一项还没有同意时，每一处都在 places 里，还没有进清单。 */
export function changesFor(db: AssistantDb, query: Query): AssistantChange[] {
  if ("libraryId" in query)
    return toChanges(db, listDocumentChanges(db, query.libraryId, MAX_DOCUMENT_CHANGES));
  if ("taskId" in query) return toChanges(db, listChanges(db, query.taskId));
  const item = findItem(db, query.itemId);
  if (!item) return [];
  const planned = placesOf(item).map((place, index) => toPlannedChange(item, place, index));
  return [...planned, ...toChanges(db, listItemChanges(db, item.id))];
}

function toChanges(db: AssistantDb, rows: readonly ChangeRow[]): AssistantChange[] {
  const taskIds = new Set(rows.map(({ task_id: id }) => id));
  const kept = new Set([...taskIds].flatMap((id) => [...undoableSteps(db, id)]));
  return rows.map((row) => toChange(row, kept));
}

/** 编号只用来认出是哪一行，不能拿去退回或说明结果。 */
function toPlannedChange(item: ItemRow, place: PlannedPlace, index: number): AssistantChange {
  return {
    id: `${item.id}:${index}`,
    taskId: item.task_id,
    document: item.document,
    action: item.action,
    spot: place.spot,
    state: place.reason ? "skipped" : "ready",
    undoing: false,
    undoable: false,
    before: place.before,
    after: place.after,
    reason: place.reason ?? null,
    expects: place.expects ?? null,
    issue: null,
    shown: null,
    at: null,
  };
}

function toChange(row: ChangeRow, kept: ReadonlySet<string>): AssistantChange {
  return {
    id: row.id,
    taskId: row.task_id,
    document: row.document,
    action: row.action,
    spot: JSON.parse(row.spot) as EditSpot,
    state: row.state,
    undoing: row.undoing === 1,
    undoable: isUndoable(row, kept),
    before: row.before,
    after: row.after,
    reason: row.reason,
    expects: row.expects,
    issue: readJson<ConnectorIssue | null>(row.issue, null),
    shown: row.shown,
    at: row.at,
  };
}
