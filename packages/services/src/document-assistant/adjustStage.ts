import type { EditSpot } from "@mcode/shared";
import { isConsented } from "./consent.js";
import type { AssistantDb } from "./database.js";
import { ungrantedText } from "./documentProblem.js";
import { listDocuments } from "./documentStore.js";
import { approveItem } from "./itemApproval.js";
import { type ChangeRow, dropChange, listChanges, listItemChanges } from "./ledgerStore.js";
import { ledgerText, spotText } from "./ledgerText.js";
import { runToolLoop } from "./modelLoop.js";
import { rewrittenDocuments, toNewItems } from "./planCard.js";
import {
  columnsOf,
  findItem,
  insertItems,
  type ItemRow,
  listItems,
  type NewItem,
} from "./planStore.js";
import { ADJUST_PROMPT, adjustTurn } from "./prompts.js";
import { clipText, oneLine } from "./resultText.js";
import { skipChanges } from "./skipChanges.js";
import type { TaskSession } from "./taskSession.js";
import { addMessage, markHandled, newWords } from "./threadStore.js";
import { inputOf, runGranted, runToolbox, type Toolbox } from "./toolbox.js";
import { ToolInputError } from "./toolInput.js";
import { RUN_TOOLS } from "./toolSchemas.js";

/**
 * 做到一半，用户又说了话：在下一步之前弄明白后面怎么变。不想做的去掉；想多做的，在同意过的范围里就接着做，
 * 超出的留到最后问。能不能直接做由程序查库决定，不看模型怎么说。
 */
export async function runAdjustStage(session: TaskSession): Promise<void> {
  const { taskId, memory } = session;
  memory.book.forget();
  const toolbox = await runToolbox(session);
  const start = await session.read((db) => ({
    items: listItems(db, taskId, "approved"),
    documents: listDocuments(db, taskId),
    ledger: ledgerText(db, taskId),
    said: newWords(db, taskId),
  }));
  const titles = new Map(start.documents.map(({ number, title }) => [number, oneLine(title)]));
  const items = await session.read((db) =>
    start.items.map((item, index) => itemLine(db, item, index + 1, titles)),
  );
  // 说过的话做完才算处理过：停在一半时，接着做还会再看一遍。
  const heard = new Set(start.said.map(({ id }) => id));
  const words = start.said.map(({ text }) => text);
  let isReminded = false;
  const reply = await runToolLoop<string>(
    session,
    [
      { role: "system", content: ADJUST_PROMPT },
      { role: "user", content: adjustTurn({ ...start, items, words, now: Date.now() }) },
    ],
    {
      tools: RUN_TOOLS,
      thinking: "middle",
      beforeRound: async (messages) => {
        const more = (await session.read((db) => newWords(db, taskId))).filter(
          ({ id }) => !heard.has(id),
        );
        for (const { id, text } of more) {
          heard.add(id);
          messages.push({ role: "user", content: `用户又说：\n${text}` });
        }
      },
      run: async (name, input, { maxChars }) => {
        if (name === "skip_changes") {
          const { item: number, places } = inputOf(name, input);
          const item = start.items[number - 1];
          if (!item) throw new ToolInputError(`计划里没有第 ${number} 项。`);
          const count = await skipChanges(session, toolbox, item, places ?? null);
          return {
            text: count > 0 ? `去掉了 ${count} 处。` : "没有去掉：已经改好了，或者不在这一项里。",
          };
        }
        const before = toolbox.planner.entries.length;
        const text = await runGranted(
          () => toolbox.run(name, input, maxChars),
          (what) => ungrantedText(what, "现在正在改别的，请用户等做完再说一次。"),
        );
        const added = toolbox.planner.entries.slice(before);
        if (added.length === 0) return { text };
        const isCovered = await session.read((db) =>
          judged(db, session, toolbox)
            .slice(-toNewItems(added, new Set()).length)
            .every(({ source }) => source !== null),
        );
        return {
          text: `${text}\n${isCovered ? "在用户同意过的范围里，会直接做。" : "用户还没有同意过，做完别的以后程序会单独问用户，不要说会直接做。"}`,
        };
      },
      onText: (text) => {
        if (text || isReminded) return { end: text };
        isReminded = true;
        return { again: "用一两句话告诉用户你怎么理解的。" };
      },
    },
  );
  await session.save((db, task) => {
    const now = Date.now();
    markHandled(db, heard);
    if (reply)
      addMessage(db, { threadId: task.thread_id, taskId, role: "assistant", text: reply }, now);
    for (const { item, source } of judged(db, session, toolbox)) {
      for (const { id } of replacedBy(db, taskId, item)) dropChange(db, id);
      insertItems(db, taskId, null, [item]);
      if (source) approveItem(db, findItem(db, item.id)!, source.approved_at!, now);
    }
  });
}

interface Judged {
  item: NewItem;
  /** 在哪一项的范围里；要先问用户的为 null。 */
  source: ItemRow | null;
}

/** 中途加的每一项能不能直接做。回答模型和真的写进计划用的是同一个判断。 */
function judged(db: AssistantDb, { taskId, memory }: TaskSession, { planner }: Toolbox): Judged[] {
  const { entries } = planner;
  const drafts = entries.flatMap((entry) => entry.drafts);
  const found: Judged[] = [];
  for (const item of toNewItems(entries, rewrittenDocuments(db, taskId, drafts, memory.book)))
    found.push({ item, source: coveringItem(db, taskId, item, found) });
  return found;
}

/** 同一处换了写法：原来那样写已经不是用户要的。 */
function replacedBy(db: AssistantDb, taskId: string, item: NewItem): ChangeRow[] {
  if (item.action !== "set-text" && item.action !== "set-values") return [];
  const spots = new Set(item.places.map(({ spot }) => JSON.stringify(spot)));
  return listChanges(db, taskId, "ready").filter(
    ({ document, spot }) => document === item.document && spots.has(spot),
  );
}

/**
 * 同一篇、同一种动作、同一张表，列都是同意过的，处数也没有超过上限。要单独打勾的（删除、新网址等）一律要问：
 * 用户勾的是当时列出来的那几处，不是这一种事。上限按项算，中途加的占用它的，不另外给。
 */
function coveringItem(
  db: AssistantDb,
  taskId: string,
  item: NewItem,
  before: readonly Judged[],
): ItemRow | null {
  if (item.dangers.length > 0) return null;
  const isSame = (other: { document: number; action: string }, gridId: string | null) =>
    other.document === item.document && other.action === item.action && gridId === item.gridId;
  const same = listItems(db, taskId, "approved").filter((row) => isSame(row, row.grid_id));
  const replaced = new Set(replacedBy(db, taskId, item).map(({ id }) => id));
  const countOf = (row: ItemRow) =>
    listItemChanges(db, row.id).filter(({ id }) => !replaced.has(id)).length;
  const added = same.filter((row) => row.card_id === null);
  const extra = added.reduce((count, row) => count + countOf(row), item.count);
  const earlier = before
    .filter((other) => other.source !== null && isSame(other.item, other.item.gridId))
    .reduce((count, other) => count + other.item.count, 0);
  return (
    same.find((row) => {
      const columns = columnsOf(row);
      return (
        row.card_id !== null &&
        row.danger === null &&
        isConsented(row, Date.now()) &&
        item.columns.every((column) => columns.includes(column)) &&
        countOf(row) + extra + earlier <= row.max_places
      );
    }) ?? null
  );
}

/** 例如“第 2 项《问题表》把“状态”改成“已回复”：120 处，改好 37 处，还有 83 处，下一处是第 41 行”。 */
function itemLine(
  db: AssistantDb,
  item: ItemRow,
  number: number,
  titles: ReadonlyMap<number, string>,
): string {
  const rows = listItemChanges(db, item.id);
  const left = rows.filter(({ state }) => state === "ready");
  const applied = rows.filter(({ state }) => state === "applied").length;
  const next = left[0] ? `，下一处是${spotText(JSON.parse(left[0].spot) as EditSpot)}` : "";
  return `第 ${number} 项《${clipText(titles.get(item.document) ?? "", 100)}》${oneLine(item.text)}：${rows.length} 处，改好 ${applied} 处，还有 ${left.length} 处${next}`;
}
