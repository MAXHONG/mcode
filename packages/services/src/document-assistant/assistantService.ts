import { changesFor } from "./changeView.js";
import type { IDocumentAssistantService } from "./contract.js";
import { type AssistantThread, isSameCompanySiteDocument } from "@mcode/shared";
import type { DocumentEditing } from "#src/connectors/editing.js";
import { toPublicError } from "./failure.js";
import type { HistoryActions } from "./historyActions.js";
import {
  clearOriginalsSchema,
  decideSchema,
  listChangesSchema,
  listThreadsSchema,
  parseInput,
  resolveChangesSchema,
  rowsSchema,
  sendSchema,
  stopSchema,
  taskSchema,
  threadSchema,
  undoSchema,
} from "./inputSchemas.js";
import type { AssistantDb } from "./database.js";
import type { AssistantParts } from "./parts.js";
import type { TaskActions } from "./taskActions.js";
import type { TaskRunner } from "./taskRunner.js";
import { listTasks } from "./taskStore.js";
import { toTaskView } from "./taskView.js";
import { findThread, listMessages, listThreads, namedInThreads } from "./threadStore.js";

/** 点名过这一篇的对话。两边都有文档编号时按编号对，没有时（短网址、还没有打开过）按网址对。 */
function threadsAbout(db: AssistantDb, editing: DocumentEditing, url: string): string[] {
  const page = editing.recognize(url);
  if (!page) return [];
  const isPage = (named: { url: string | null; remoteId: string | null }) => {
    const remoteId =
      named.remoteId ?? (named.url === null ? null : editing.recognize(named.url)?.remoteId);
    if (remoteId && page.remoteId) return remoteId === page.remoteId;
    return named.url !== null && isSameCompanySiteDocument(named.url, url);
  };
  return namedInThreads(db, page.connector)
    .filter(isPage)
    .map(({ threadId }) => threadId);
}

/** 校验入参，把内部错误换成对外的；事情在 TaskActions 和 HistoryActions 里做。 */
export function createAssistantService(
  parts: AssistantParts,
  runner: TaskRunner,
  actions: TaskActions,
  history: HistoryActions,
): IDocumentAssistantService {
  const { database, logger } = parts;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, logger);
    }
  }

  async function getThread(threadId: string): Promise<AssistantThread | null> {
    await actions.stopAbandoned();
    const accounts = await parts.editing.accounts();
    return database.read((db) => {
      const thread = findThread(db, threadId);
      if (!thread) return null;
      const now = Date.now();
      const { claimStaleMs } = parts.timings;
      const tasks = listTasks(db, threadId).map((task) =>
        toTaskView(db, task, { token: runner.token, accounts, claimStaleMs, now }),
      );
      const messages = listMessages(db, threadId, now);
      return { ...thread, state: tasks.at(-1)?.state ?? null, messages, tasks };
    }, null);
  }

  return {
    getThread: (input) =>
      run("get-thread", () => getThread(parseInput(threadSchema, input).threadId)),
    listThreads: (input) =>
      run("list-threads", async () => {
        const { url, ...query } = parseInput(listThreadsSchema, input);
        await actions.stopAbandoned();
        return database.read((db) => {
          if (url === undefined) return listThreads(db, query);
          return listThreads(db, { ...query, threadIds: threadsAbout(db, parts.editing, url) });
        }, []);
      }),
    removeThread: (input) =>
      run("remove-thread", () => history.removeThread(parseInput(threadSchema, input).threadId)),

    send: (input) => run("send", () => actions.send(parseInput(sendSchema, input))),
    decide: (input) => run("decide", () => actions.decide(parseInput(decideSchema, input))),
    stop: (input) =>
      run("stop", () => {
        const { taskId, forGood } = parseInput(stopSchema, input);
        return forGood ? actions.finish(taskId) : actions.stop({ taskId });
      }),
    resume: (input) => run("resume", () => actions.resume(parseInput(taskSchema, input))),
    undo: (input) => run("undo", () => actions.undo(parseInput(undoSchema, input))),

    getRows: (input) =>
      run("get-rows", async () => parts.shownRows.get(parseInput(rowsSchema, input).rowsId)),
    listChanges: (input) =>
      run("list-changes", () => {
        const query = parseInput(listChangesSchema, input);
        return database.read((db) => changesFor(db, query), []);
      }),
    resolveChanges: (input) =>
      run("resolve-changes", () => {
        const { changeIds, applied } = parseInput(resolveChangesSchema, input);
        return history.resolveChanges(changeIds, applied);
      }),
    clearOriginals: (input) =>
      run("clear-originals", () => {
        const target = parseInput(clearOriginalsSchema, input);
        return history.clearOriginals("taskId" in target ? target.taskId : null);
      }),
  };
}
