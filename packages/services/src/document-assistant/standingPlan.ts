import type { AssistantDb } from "./database.js";
import { retryVersions } from "./documentStore.js";
import { dropReady, listChanges, listSteps } from "./ledgerStore.js";
import {
  currentCard,
  type ItemRow,
  listItems,
  listOpenCards,
  placesOf,
  voidCards,
  voidItems,
} from "./planStore.js";
import { bookGivenUp } from "./stepBooking.js";

/** 做到一半攒下来的，要最后问用户：卡片已经出了，或还没有出。 */
export function extraItems(db: AssistantDb, taskId: string): ItemRow[] {
  const cards = new Set(
    listOpenCards(db, taskId).flatMap(({ id, kind }) => (kind === "extra" ? [id] : [])),
  );
  return listItems(db, taskId, "proposed").filter(
    ({ card_id: cardId, work }) => work !== null && (cardId === null || cards.has(cardId)),
  );
}

/** 用户同意过、还没有做完的有几处，连同攒着要问的。 */
export function leftPlaces(db: AssistantDb, taskId: string): number {
  const asked = extraItems(db, taskId).flatMap(placesOf);
  return (
    listChanges(db, taskId, "ready").length +
    listChanges(db, taskId, "sending").length +
    asked.filter(({ reason }) => !reason).length
  );
}

/**
 * 说完话、不要新计划了、退完几处以后，任务回到哪里：有卡片就接着等，同意过的没做完就还停在那里，都没有才结束。
 * 用户只是问了一句，原来的计划不能跟着没了。
 */
export function restingState(db: AssistantDb, taskId: string): "waiting" | "stopped" | "done" {
  if (currentCard(db, taskId)) return "waiting";
  return leftPlaces(db, taskId) > 0 ? "stopped" : "done";
}

/** 同意了新的计划：原来的整个换掉，做到一半的请用户自己看。没存成版本的几篇，这一次动手之前再试。 */
export function replacePlan(db: AssistantDb, taskId: string, cardId: string, now: number): void {
  for (const step of listSteps(db, taskId, "half"))
    if (step.first_id === null) bookGivenUp(db, step, now);
  voidCards(db, taskId);
  voidItems(db, taskId, cardId);
  dropReady(db, taskId);
  retryVersions(db, taskId);
}
