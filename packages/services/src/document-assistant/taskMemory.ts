import type { McodeWorkspaceModelMessage } from "@mcode/shared";
import { DocumentBook } from "./documentBook.js";

/** 一个任务在这个进程里记着的东西。重启、或者中间由别的进程做过以后重新读，不恢复。 */
export interface TaskMemory {
  /** 记下这些的时候是第几次认领。 */
  claims: number;
  book: DocumentBook;
  /** 出计划时和模型说过的话，用户改要求以后接着用。 */
  conversation: McodeWorkspaceModelMessage[];
}

export const newMemory = (claims: number): TaskMemory => ({
  claims,
  book: new DocumentBook(),
  conversation: [],
});
