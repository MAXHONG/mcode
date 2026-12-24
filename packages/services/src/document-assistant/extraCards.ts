import { type EditSpot } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { type DocumentRow, listDocuments } from "./documentStore.js";
import { listChanges, listItemChanges } from "./ledgerStore.js";
import { effectNotices, postCard, toCardItem } from "./planCard.js";
import {
  type CardBody,
  effectsOf,
  type ItemRow,
  labelsOf,
  listItems,
  placesOf,
  updateItem,
  workOf,
} from "./planStore.js";

/** 没有历史版本的那几篇，勾选用的编号。 */
export const versionChoice = (document: number) => `document-${document}`;

/**
 * 能做的都做完以后，还要问用户的：先问没存成版本的几篇（做它们时还可能发现别的要问），再问计划之外的。
 * 返回有没有出卡片。
 */
export function postExtraCard(db: AssistantDb, taskId: string, now: number): boolean {
  const waiting = new Set(listChanges(db, taskId, "ready").map(({ document }) => document));
  const unsaved = listDocuments(db, taskId).filter(
    ({ number, version_state: state }) => state === "failed" && waiting.has(number),
  );
  if (unsaved.length > 0) {
    const documents = unsaved.map(({ number }) => ({
      id: versionChoice(number),
      document: number,
    }));
    postCard(db, taskId, { kind: "no-version", documents }, [], now);
    return true;
  }
  const asked: ItemRow[] = [];
  const items = listItems(db, taskId, "proposed").flatMap((item) => {
    const work = workOf(item);
    const places = placesToAsk(db, item);
    if (item.card_id !== null || !work) return [];
    if (places.length === 0) {
      updateItem(db, item.id, { state: "void" });
      return [];
    }
    asked.push(item);
    return [
      toCardItem({ ...item, labels: labelsOf(item), addedAt: item.added_at }, work, places, []),
    ];
  });
  if (asked.length === 0) return false;
  const body: CardBody = {
    kind: "extra",
    items,
    notices: effectNotices(asked.map((item) => ({ ...item, effects: effectsOf(item) }))),
  };
  const cardId = postCard(db, taskId, body, [], now);
  for (const { id } of asked) updateItem(db, id, { card_id: cardId });
  return true;
}

/**
 * 整篇退回之前问一次。others 是各篇存版本以后有没有别人改过；again 是用户勾过、退之前再查又不一样了，要重新看。
 */
export function postRestoreCard(
  db: AssistantDb,
  taskId: string,
  documents: readonly DocumentRow[],
  { others, again }: { others: ReadonlyMap<number, boolean | null>; again: boolean },
  now: number,
): void {
  const listed = documents.map(({ number, version_at: savedAt }) => ({
    id: versionChoice(number),
    document: number,
    savedAt: savedAt ?? 0,
    others: others.get(number) ?? null,
  }));
  postCard(db, taskId, { kind: "restore", again, documents: listed }, [], now);
}

/** 用户中途要求多做的还只在这一项里；写到一半挪出来的，清单里已经有了。 */
function placesToAsk(db: AssistantDb, item: ItemRow) {
  const planned = placesOf(item).filter(({ reason }) => !reason);
  if (planned.length > 0) return planned;
  return listItemChanges(db, item.id, "ready").map(
    ({ spot, column_id: columnId, before, after }) => ({
      spot: JSON.parse(spot) as EditSpot,
      columnId,
      before,
      after,
    }),
  );
}
