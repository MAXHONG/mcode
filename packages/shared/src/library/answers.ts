import type { LibraryIssue, LibraryModelRef, LibrarySourceState } from "./contract.js";

/** 资料库问答的对外类型。答案正文是 Markdown，出处以 citationLink.ts 的链接写在文中。 */

export type LibraryTurnStatus = "running" | "done" | "failed" | "cancelled";

export type LibraryTurnStage = "searching" | "reading" | "answering";

export interface LibraryCitation {
  /** 从 1 开始，与答案正文里的出处编号一致。 */
  index: number;
  documentId: string;
  title: string;
  section: string | null;
  anchor: string | null;
  quote: string | null;
  sourceUrl: string | null;
  /** 摘录是否已在当前原文里核对到。 */
  verified: boolean;
  sourceState: LibrarySourceState;
  sourceModifiedAt: number;
}

/** 回答时没有算进去或可能不准的文档数量。 */
export interface LibraryCoverage {
  documents: number;
  notReady: number;
  missing: number;
  changed: number;
}

export interface LibraryTurn {
  id: string;
  conversationId: string;
  question: string;
  status: LibraryTurnStatus;
  stage: LibraryTurnStage | null;
  answer: string;
  citations: LibraryCitation[];
  coverage: LibraryCoverage | null;
  issue: LibraryIssue | null;
  model: LibraryModelRef | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface LibraryConversationSummary {
  id: string;
  title: string;
  turnCount: number;
  running: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryConversation extends LibraryConversationSummary {
  turns: LibraryTurn[];
}

export interface LibraryAskInput {
  conversationId: string | null;
  question: string;
}

export interface LibraryAskResult {
  conversationId: string;
  turnId: string;
}
