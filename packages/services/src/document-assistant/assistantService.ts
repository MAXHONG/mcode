import { changesFor } from "./changeView.js";
import type { IDocumentAssistantService } from "./contract.js";
import type { AssistantThread } from "@mcode/shared";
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
import type { AssistantParts } from "./parts.js";
import type { TaskActions } from "./taskActions.js";
import type { TaskRunner } from "./taskRunner.js";
import { listTasks } from "./taskStore.js";
import { toTaskView } from "./taskView.js";
import { findThread, listMessages, listThreads } from "./threadStore.js";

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
        const query = parseInput(listThreadsSchema, input);
        await actions.stopAbandoned();
        return database.read((db) => listThreads(db, query), []);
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
