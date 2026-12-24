import type { McodeWorkspaceModelMessage } from "@mcode/shared";
import { DocumentBook } from "./documentBook.js";
import { ReadingRecord } from "./readingRecord.js";

/** 一篇分段读到一半的要点，停下来以后接着读时不用从头来。键是那一段内容的摘要。 */
export interface WholeNotes {
  question: string;
  /** 一段最多多少 token；厂商嫌长时会缩短。 */
  pieceTokens: number;
  pieces: Map<string, string>;
}

/** 一个任务在这个进程里记着的东西。重启、或者中间由别的进程做过以后重新读，不恢复。 */
export interface TaskMemory {
  /** 记下这些的时候是第几次认领。 */
  claims: number;
  book: DocumentBook;
  /** 出计划时和模型说过的话，用户改要求以后接着用。 */
  conversation: McodeWorkspaceModelMessage[];
  record: ReadingRecord;
  /** 键是文档编号。用户说了新的话，原来的要点就不一定够用，全部丢掉。 */
  notes: Map<number, WholeNotes>;
}

export const newMemory = (claims: number): TaskMemory => ({
  claims,
  book: new DocumentBook(),
  conversation: [],
  record: new ReadingRecord(),
  notes: new Map(),
});
