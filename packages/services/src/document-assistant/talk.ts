import { randomUUID } from "node:crypto";
import { ConnectorError, isApprovalText, isResumeText, type LibraryModelRef } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { closeRestore } from "./decisions.js";
import { addNamed, listDocuments, listNamed, type NamedDocument } from "./documentStore.js";
import {
  cardBody,
  currentCard,
  listItems,
  listOpenCards,
  updateItem,
  voidCard,
  voidCards,
} from "./planStore.js";
import { restingState } from "./standingPlan.js";
import {
  insertTask,
  leaveTask,
  listTasks,
  stopTask,
  type TaskRow,
  updateTask,
} from "./taskStore.js";
import { addMessage } from "./threadStore.js";

/** remoteId 是从网址认出来的；同一篇的网址可能写法不同。 */
export type Named = Omit<NamedDocument, "position" | "document"> & { remoteId?: string | null };

/**
 * 卡片等着的时候只说了“好的”这类话，又没有新点名别的文档：卡片原样留着等用户点。这句话不是同意，也不是新的
 * 要求，重新出计划只会让用户再等一遍。
 */
export function cardToKeep(
  db: AssistantDb,
  threadId: string,
  text: string,
  named: readonly Named[],
): string | null {
  const last = listTasks(db, threadId).at(-1);
  if (last?.state !== "waiting" || !isApprovalText(text)) return null;
  const card = currentCard(db, last.id);
  if (!card || card.kind === "question") return null;
  return namesNothingNew(db, last.id, named) ? last.id : null;
}

/** 停住的时候整句只说了“接着做”：和点那个按钮一样，不交给模型去猜。同意记录仍由库里的那一份算。 */
export function taskToResume(
  db: AssistantDb,
  threadId: string,
  text: string,
  named: readonly Named[],
): TaskRow | null {
  const last = listTasks(db, threadId).at(-1);
  if (last?.state !== "stopped" || !isResumeText(text)) return null;
  return namesNothingNew(db, last.id, named) ? last : null;
}

function namesNothingNew(db: AssistantDb, taskId: string, named: readonly Named[]): boolean {
  const known = [...listNamed(db, taskId), ...listDocuments(db, taskId)];
  return named.every((document) =>
    known.some((row) =>
      document.library_id
        ? row.library_id === document.library_id
        : row.url === document.url ||
          ("remote_id" in row &&
            row.connector === document.connector &&
            row.remote_id === document.remoteId),
    ),
  );
}

/**
 * 用户的话交给哪个任务：没做完的接着用，其余的新开一个。原来的计划、卡片和没做的几处都留着，用户可能只是问一句；
 * 同意了新的计划才换掉。
 */
export function taskToTalk(
  db: AssistantDb,
  threadId: string,
  model: LibraryModelRef,
  named: readonly Named[],
  now: number,
): string {
  for (const task of listTasks(db, threadId)) {
    if (task.undoing) throw new ConnectorError("busy");
    // 出了整篇退回的卡片又接着说话，就是不退了。
    if (task.state === "waiting" && currentCard(db, task.id)?.kind === "restore")
      closeCard(db, task, now);
  }
  const last = listTasks(db, threadId).at(-1);
  if (!last || last.state === "done") {
    const id = randomUUID();
    insertTask(db, { id, threadId, model }, now);
    // 接着说“再把没做成的做一次”时，不用重新点名。
    if (last && named.length === 0) addNamed(db, id, targetsOf(db, last.id));
    return id;
  }
  if (last.state === "reading" || last.state === "running") return last.id;
  const card = currentCard(db, last.id);
  const body = card && cardBody(card);
  // 说的话就是回答。卡片会收起来，问过什么要留在对话里。
  if (body?.kind === "question")
    addMessage(db, { threadId, taskId: last.id, role: "assistant", text: body.text }, now);
  if (card && isAsking(card.kind)) voidCard(db, card.id);
  updateTask(
    db,
    last.id,
    {
      state: "reading",
      talking: 1,
      provider_id: model.providerId,
      model_id: model.modelId,
      finished_at: null,
      rounds: 0,
      worked_ms: 0,
      comments_declined: 0,
      declined: 0,
    },
    now,
  );
  return last.id;
}

const isAsking = (kind: string) => kind === "question" || kind === "grant";

function targetsOf(db: AssistantDb, taskId: string): Named[] {
  return listDocuments(db, taskId).flatMap(({ role, url, connector, account_id }) =>
    role === "target" && url ? [{ url, connector, account_id, library_id: null }] : [],
  );
}

/** 等用户的时候点了停止：整篇退回的等于都不勾，提问和授权只收起这一张，其余的卡片都作废。 */
export function closeCard(db: AssistantDb, task: TaskRow, now: number): void {
  const card = currentCard(db, task.id);
  if (card?.kind === "restore") {
    voidCard(db, card.id);
    return closeRestore(db, task, now);
  }
  if (card && isAsking(card.kind)) {
    voidCard(db, card.id);
    const state = restingState(db, task.id);
    if (state === "waiting") return leaveTask(db, task.id, { state }, now);
  }
  // 做到一半才发现要问的，接着做时再问一次。
  const extra = new Set(
    listOpenCards(db, task.id).flatMap(({ id, kind }) => (kind === "extra" ? [id] : [])),
  );
  for (const { id, card_id: cardId } of listItems(db, task.id, "proposed"))
    if (cardId !== null && extra.has(cardId)) updateItem(db, id, { card_id: null });
  voidCards(db, task.id);
  stopTask(db, task.id, { reason: "user" }, now);
}
