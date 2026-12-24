import type { AssistantSkipReason } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { listDocuments } from "./documentStore.js";
import { type ChangeRow, countChanges, listChanges, listItemChanges } from "./ledgerStore.js";
import { askModel, withoutThinking } from "./modelLoop.js";
import { listItems } from "./planStore.js";
import { CLOSING_PROMPT, closingTurn } from "./prompts.js";
import { clipText, oneLine } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { ClaimLost } from "./taskStop.js";
import type { TaskRow } from "./taskStore.js";
import { userWords } from "./threadStore.js";

const MAX_NOTE_CHARS = 1_000;
const MAX_TITLE_CHARS = 100;

/** 用户自己不要的不算没做成。 */
const NOT_WANTED: ReadonlySet<AssistantSkipReason | null> = new Set(["declined", "left-out"]);

/** 要做的都写成了才让模型说一句；说不出来也不影响结果，结果由程序写。 */
export async function closingNote(session: TaskSession): Promise<string | null> {
  const turn = await session.read((db, task) => (isAllDone(db, task) ? turnFor(db, task) : null));
  if (turn === null) return null;
  try {
    const { text } = await askModel(
      session,
      [
        { role: "system", content: CLOSING_PROMPT },
        { role: "user", content: turn },
      ],
      { thinking: "least" },
    );
    return clipText(withoutThinking(text), MAX_NOTE_CHARS) || null;
  } catch (error) {
    if (error instanceof ClaimLost) throw error;
    return null;
  }
}

function isAllDone(db: AssistantDb, { id }: TaskRow): boolean {
  const counts = countChanges(db, id);
  if (counts.applied === 0 || counts["not-applied"] + counts.unknown > 0) return false;
  return listChanges(db, id, "skipped").every(
    ({ reason }) => reason === "unchanged" || NOT_WANTED.has(reason),
  );
}

function turnFor(db: AssistantDb, task: TaskRow): string {
  const documents = listDocuments(db, task.id);
  const titles = new Map(documents.map(({ number, title }) => [number, title]));
  const lines = (isCounted: (change: ChangeRow) => boolean) =>
    listItems(db, task.id).flatMap(({ id, document, text }) => {
      const count = listItemChanges(db, id).filter(isCounted).length;
      const title = clipText(oneLine(titles.get(document) ?? ""), MAX_TITLE_CHARS);
      return count > 0 ? [`- 《${title}》${text}：${count} 处`] : [];
    });
  const done = lines(({ state }) => state === "applied");
  const left = lines(({ state, reason }) => state === "skipped" && NOT_WANTED.has(reason));
  const partial = documents.flatMap(({ complete, title }) =>
    complete === 0 ? [`- 《${clipText(oneLine(title), MAX_TITLE_CHARS)}》`] : [],
  );
  return closingTurn({ words: userWords(db, task.thread_id), done, left, partial });
}
