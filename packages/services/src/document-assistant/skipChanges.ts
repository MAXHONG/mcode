import type { OpenDocument } from "./documentBook.js";
import { latestMark } from "./documentStore.js";
import { locateRow } from "./gridSnapshot.js";
import { plainRef } from "./labels.js";
import { type ChangeRow, listItemChanges, updateChange } from "./ledgerStore.js";
import { type ItemRow, type ItemWork, workOf } from "./planStore.js";
import type { TaskSession } from "./taskSession.js";
import type { Toolbox } from "./toolbox.js";
import { ToolInputError } from "./toolInput.js";

type Seen = { kind: "row" | "block"; gridId: string; id: string; mark: string };

/** 计划里还没做的，按用户的意思不做了。返回去掉了几处。 */
export async function skipChanges(
  session: TaskSession,
  toolbox: Toolbox,
  item: ItemRow,
  labels: readonly string[] | null,
): Promise<number> {
  const isWanted = labels ? await matcherOf(session, toolbox, item, labels) : () => true;
  return session.save((db) => {
    const at = Date.now();
    const rows = listItemChanges(db, item.id, "ready").filter(isWanted);
    for (const { id } of rows) updateChange(db, id, { state: "skipped", reason: "left-out", at });
    return rows.length;
  });
}

/** 用户说的“第 12 行”“第 3 段”是现在的位置，计划里记的是当时的，都换成读到的那一处再比。 */
async function matcherOf(
  session: TaskSession,
  { access, reading, planner }: Toolbox,
  item: ItemRow,
  labels: readonly string[],
): Promise<(row: ChangeRow) => boolean> {
  const work = workOf(item);
  const document: OpenDocument = await access.get(item.document);
  if (work?.kind === "comments") {
    const { book } = session.memory;
    const wanted = new Set(
      labels.map((label) => {
        const found = book.findComment(document.number, label);
        if (!found) throw new ToolInputError(`没有评论 ${plainRef(label)}。`);
        return found.comment.id;
      }),
    );
    return ({ target }) => wanted.has(work.each[target]?.commentId ?? "");
  }
  const seen = work ? placesSeen(work) : [];
  const [first] = seen;
  if (!first) throw new ToolInputError("这一项只能整项不做，不要写 places。");
  const latest = await session.read((db) =>
    seen.map((place) => latestMark(db, item.task_id, item.document, place)),
  );
  if (first.kind === "row") {
    const snapshot = await reading.gridById(document, first.gridId);
    if (!snapshot) return () => false;
    const wanted = new Set(
      planner.rowsOf(document, snapshot, labels).map(({ row }) => `${row.rowId} ${row.mark}`),
    );
    return ({ target }) => {
      const now = locateRow(snapshot.rows, latest[target]!)?.row;
      return now !== undefined && wanted.has(`${now.rowId} ${now.mark}`);
    };
  }
  const { blocks } = await reading.text(document);
  const wanted = new Set(
    planner.blocksOf(document, blocks, labels).map(({ block }) => `${block.blockId} ${block.mark}`),
  );
  return ({ target }) => wanted.has(`${latest[target]!.id} ${latest[target]!.mark}`);
}

/** 这一项的每一处，出计划时读到的位置和摘要；新增的、整张表的没有。 */
function placesSeen(work: ItemWork): Seen[] {
  const row = (gridId: string, rowId: string, mark: string): Seen => ({
    kind: "row",
    gridId,
    id: rowId,
    mark,
  });
  const block = (blockId: string, mark: string): Seen => ({
    kind: "block",
    gridId: "",
    id: blockId,
    mark,
  });
  switch (work.kind) {
    case "write-rows":
      return work.rows.map(({ rowId, seen }) => row(work.gridId, rowId, seen));
    case "write-text":
      return work.blocks.map(({ blockId, seen }) => block(blockId, seen));
    case "comments":
      return [];
    case "change":
      switch (work.change.action) {
        case "set-values": {
          const { gridId, items } = work.change;
          return items.map(({ rowId, seen }) => row(gridId, rowId, seen));
        }
        case "set-text":
          return work.change.items.map(({ blockId, seen }) => block(blockId, seen));
        case "remove":
          return work.change.items.map(({ place, seen }) =>
            place.kind === "row"
              ? row(place.gridId, place.rowId, seen)
              : block(place.blockId, seen),
          );
        default:
          return [];
      }
  }
}
