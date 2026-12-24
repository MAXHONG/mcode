import type { EditChange } from "#src/connectors/editingData.js";
import { narrowChange, type PlaceKey } from "./changeShape.js";
import { listCompositions } from "./compositionStore.js";
import type { AssistantDb } from "./database.js";
import { latestMark, type PlaceMark } from "./documentStore.js";
import { bodyOf, type ChangeRow, findStep, listItemChanges } from "./ledgerStore.js";
import { type ItemRow, workOf } from "./planStore.js";
import { readyNow } from "./rowOrder.js";
import { commentMark, markOf } from "./stepBooking.js";

/** 接下来要写的一个改动，只含清单里还没做的几处。 */
export interface PendingChange {
  item: ItemRow;
  change: EditChange;
  /** target 是在 change 里的下标，和清单里记的不一定相同。 */
  places: Array<PlaceKey & { row: ChangeRow }>;
  /** 同意以后才由模型写的：有没有新网址、有没有清空格子，要重新看。 */
  isWrittenLater: boolean;
}

/** 这一项里已经有内容、还没写的；内容还没有写出来的返回 null。 */
export function nextPending(db: AssistantDb, item: ItemRow): PendingChange | null {
  const work = workOf(item);
  const ready = readyNow(db, item);
  if (!work || work.kind === "comments" || ready.length === 0) return null;
  if (work.kind === "change") return narrowed(db, item, work.change, ready, null);
  for (const { change, targets } of listCompositions(db, item.id)) {
    const written = new Set(targets);
    const rows = ready.filter(({ target }) => written.has(target));
    if (rows.length > 0) return narrowed(db, item, change, rows, targets);
  }
  return null;
}

/** 处理评论时，一条评论的一样。 */
export function pendingComment(
  db: AssistantDb,
  item: ItemRow,
  row: ChangeRow,
): PendingChange | null {
  const work = workOf(item);
  const each = work?.kind === "comments" ? work.each[row.target] : undefined;
  if (!each) return null;
  return {
    item,
    change: withLatestMarks(db, item, each.change),
    places: [{ target: 0, columnId: row.column_id, row }],
    isWrittenLater: false,
  };
}

/** targets 是 change 里每一个在 item.work 里的下标；直接就是的为 null。 */
function narrowed(
  db: AssistantDb,
  item: ItemRow,
  change: EditChange,
  rows: readonly ChangeRow[],
  targets: readonly number[] | null,
): PendingChange {
  const places = rows.map((row) => ({
    target: targets ? targets.indexOf(row.target) : row.target,
    columnId: row.column_id,
    row,
  }));
  const only = narrowChange(change, places);
  const indexes = new Map(only.targets.map((target, index) => [target, index]));
  return {
    item,
    change: withLatestMarks(db, item, afterInserted(db, item, only.change, only.targets[0] ?? 0)),
    places: places.map((place) => ({ ...place, target: indexes.get(place.target) ?? 0 })),
    isWrittenLater: targets !== null,
  };
}

/** 插到一半接着插：接在最后插进去的那一段后面，不然顺序会反。 */
function afterInserted(
  db: AssistantDb,
  item: ItemRow,
  change: EditChange,
  firstLeft: number,
): EditChange {
  if (change.action !== "insert-text") return change;
  const last = listItemChanges(db, item.id, "applied")
    .filter(({ target }) => target < firstLeft)
    .at(-1);
  const step = last?.step_id ? findStep(db, last.step_id) : null;
  const written = step && bodyOf(step)?.places.find(({ changeId }) => changeId === last!.id);
  if (written?.place?.kind !== "block" || written.mark === null) return change;
  return { ...change, after: { blockId: written.place.blockId, seen: written.mark } };
}

/** 计划之后自己写过的那几处，换成写完以后的位置和摘要，不然会当成别人改的。 */
function withLatestMarks(db: AssistantDb, item: ItemRow, change: EditChange): EditChange {
  const latest = (seen: PlaceMark) => latestMark(db, item.task_id, item.document, seen);
  const block = <Block extends { blockId: string; seen: string }>(place: Block): Block => {
    const { id, mark } = latest({ gridId: "", id: place.blockId, mark: place.seen });
    return { ...place, blockId: id, seen: mark };
  };
  switch (change.action) {
    case "set-text":
      return { ...change, items: change.items.map(block) };
    case "insert-text":
      return { ...change, after: change.after && block(change.after) };
    case "set-values":
      return {
        ...change,
        items: change.items.map((row) => {
          const place = { gridId: change.gridId, id: row.rowId, mark: row.seen };
          const { id, mark } = latest(place);
          return { ...row, rowId: id, seen: mark };
        }),
      };
    case "remove":
      return {
        ...change,
        items: change.items.map(({ place, seen }) => {
          const { id, mark } = latest(markOf(place, seen));
          return {
            place: place.kind === "block" ? { ...place, blockId: id } : { ...place, rowId: id },
            seen: mark,
          };
        }),
      };
    case "reply":
    case "resolve":
      return { ...change, seen: latest(commentMark(change.commentId, change.seen)).mark };
    case "sort": {
      // 只在出计划时用：轮到它时，同一张表别的改动都做完了。
      const { afterEdits: _planned, ...sort } = change;
      return sort;
    }
    case "add-rows":
    case "add-view":
      return change;
  }
}

/** 写之前读到的位置和摘要，写成以后记下它对应的新的。 */
export function seenMark(change: EditChange, target: number): PlaceMark | null {
  switch (change.action) {
    case "set-text": {
      const item = change.items[target];
      return item ? { gridId: "", id: item.blockId, mark: item.seen } : null;
    }
    case "set-values": {
      const item = change.items[target];
      return item ? { gridId: change.gridId, id: item.rowId, mark: item.seen } : null;
    }
    case "remove": {
      const item = change.items[target];
      return item ? markOf(item.place, item.seen) : null;
    }
    case "reply":
    case "resolve":
      return commentMark(change.commentId, change.seen);
    case "insert-text":
    case "add-rows":
    case "sort":
    case "add-view":
      return null;
  }
}
