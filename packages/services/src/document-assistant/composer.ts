import { ConnectorError, type McodeWorkspaceModelMessage } from "@mcode/shared";
import { shownValue } from "./changeShape.js";
import { insertComposition, listCompositions } from "./compositionStore.js";
import type { AssistantDb } from "./database.js";
import type { OpenDocument } from "./documentBook.js";
import { ungrantedSource } from "./documentProblem.js";
import { latestMark, listDocuments, type PlaceMark } from "./documentStore.js";
import { type ChangeRow, listItemChanges, updateChange } from "./ledgerStore.js";
import { runToolLoop } from "./modelLoop.js";
import { type ItemRow, workOf } from "./planStore.js";
import { WRITE_PROMPT, writeTurn } from "./prompts.js";
import { isUngranted } from "./readingGrant.js";
import type { TaskSession } from "./taskSession.js";
import { userWords } from "./threadStore.js";
import { runGranted, type Toolbox } from "./toolbox.js";
import { rowsBatch, textBatch, type WriteBatch } from "./writeBatches.js";

/** 一次给模型这么多行，写完一批再给下一批。 */
export const BATCH = 50;
/** 格式不对、漏写时一批最多交几次。 */
const MAX_TRIES = 3;

/** 同意以后才写内容的一项，让模型一批一批地写。先存进库再交给连接器：重启以后不用再问模型。 */
export class Composer {
  private itemId: string | null = null;
  /** 为这一项读过的资料，下一批接着用，不再读一遍。 */
  private reads: McodeWorkspaceModelMessage[] = [];

  constructor(
    private readonly session: TaskSession,
    private readonly toolbox: Toolbox,
  ) {}

  /** 写一批。这一批里没有写出内容的，在清单里写明原因，不再问第二遍。 */
  async next(document: OpenDocument, item: ItemRow): Promise<void> {
    const { session } = this;
    if (this.itemId !== item.id) {
      this.itemId = item.id;
      this.reads = [];
      session.memory.book.forget(document.number);
    }
    const rows = await session.read((db) => {
      const written = new Set(listCompositions(db, item.id).flatMap(({ targets }) => targets));
      return listItemChanges(db, item.id, "ready").filter(({ target }) => !written.has(target));
    });
    const targets = [...new Set(rows.map(({ target }) => target))].slice(0, BATCH);
    const batch = await this.batchFor(document, item, targets);
    if (batch.size > 0) await this.ask(item, batch);
    await this.save(
      item,
      batch,
      rows.filter(({ target }) => targets.includes(target)),
    );
  }

  private async batchFor(
    document: OpenDocument,
    item: ItemRow,
    targets: readonly number[],
  ): Promise<WriteBatch> {
    const work = workOf(item);
    const find = (seen: PlaceMark) =>
      this.session.read((db) => latestMark(db, item.task_id, item.document, seen));
    const { reading } = this.toolbox;
    if (work?.kind === "write-rows") {
      const snapshot = await reading.gridById(document, work.gridId);
      return rowsBatch(document, work, targets, snapshot, find);
    }
    if (work?.kind !== "write-text") throw new ConnectorError("internal");
    return textBatch(work, targets, await reading.text(document), find);
  }

  private async ask(item: ItemRow, batch: WriteBatch): Promise<void> {
    const { session, toolbox } = this;
    const accounts = await session.parts.editing.accounts();
    const { unread, ...facts } = await session.read((db, task) => {
      const all = listDocuments(db, task.id);
      const unread = all.filter((row) => isUngranted(accounts, row));
      return {
        words: userWords(db, task.thread_id),
        // 计划里写明了没有用到的，不列给模型，免得它又去读。
        documents: all.filter((row) => !unread.includes(row)),
        samples: samplesOf(db, item),
        unread: new Set(unread.map(({ number }) => number)),
      };
    });
    const work = workOf(item);
    const how = work && "how" in work ? work.how : "";
    const content = writeTurn({ ...facts, text: item.text, how, batch });
    const messages: McodeWorkspaceModelMessage[] = [
      { role: "system", content: WRITE_PROMPT },
      { role: "user", content },
      ...this.reads,
    ];
    let tries = 0;
    await runToolLoop<true>(session, messages, {
      tools: batch.tools,
      thinking: "least",
      run: async (name, input, { maxChars }) => {
        if (name === "read_document" || name === "find_rows") {
          const read = () => toolbox.run(name, input, maxChars);
          // 别的几篇这时才发现没有授权的照旧停下：计划可能要照着它写，不能编。
          return { text: await runGranted(read, ungrantedSource, unread) };
        }
        tries += 1;
        const problems = batch.accept(input);
        const left = batch.missing();
        if ((problems.length === 0 && left.length === 0) || tries >= MAX_TRIES)
          return { text: "收到了。", end: true };
        return {
          text: [
            ...problems,
            ...(left.length > 0 ? [`还没有写：${left.join("、")}。`] : []),
            "其余的已经收下了，只补这几处；看不出该写什么的不用补，直接说“写完了”。",
          ].join("\n"),
        };
      },
      onText: () => {
        if (tries > 0) return { end: true };
        tries = 1;
        return { again: `内容要用 ${batch.tools.at(-1)} 交出来；看不出该写什么的不用列。` };
      },
    });
    this.reads = readingRounds(messages.slice(2));
  }

  private save(item: ItemRow, batch: WriteBatch, rows: readonly ChangeRow[]): Promise<void> {
    const { targets, change } = batch.result();
    return this.session.save((db) => {
      const at = Date.now();
      if (change)
        insertComposition(db, { taskId: item.task_id, item_id: item.id, targets, change }, at);
      for (const row of rows) {
        const missing = batch.reasonFor(row.target, row.column_id);
        if (missing) updateChange(db, row.id, { state: "skipped", at, ...missing });
      }
    });
  }
}

/** 用户在计划里看过的样例：每一批都照它的写法，前后才一致，也才是用户同意的样子。 */
function samplesOf(db: AssistantDb, { id }: ItemRow): string[] {
  const change = listCompositions(db, id)[0]?.change;
  if (change?.action === "set-text") return change.items.map(({ text }) => text);
  if (change?.action !== "set-values") return [];
  return change.items.map(({ values }) => Object.values(values).map(shownValue).join(" | "));
}

/** 只留读资料的那几轮；一轮是模型的一次调用和它的全部结果。 */
function readingRounds(
  messages: readonly McodeWorkspaceModelMessage[],
): McodeWorkspaceModelMessage[] {
  const kept: McodeWorkspaceModelMessage[] = [];
  let isReading = false;
  for (const message of messages) {
    if (message.role === "assistant") {
      const calls = message.toolCalls ?? [];
      isReading =
        calls.length > 0 &&
        calls.every(({ name }) => name === "read_document" || name === "find_rows");
    }
    if (isReading && message.role !== "user") kept.push(message);
  }
  return kept;
}
