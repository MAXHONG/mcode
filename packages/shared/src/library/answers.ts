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
  /** 在线文档来自哪个连接器；本机文件和旧记录没有。 */
  connector?: string;
  /** 摘录是否已在当前原文里核对到。 */
  verified: boolean;
  sourceState: LibrarySourceState;
  sourceModifiedAt: number;
}

/** 只差一项授权就能读的在线文档，一个账号的一项授权算一条。 */
export interface LibraryUnauthorized {
  connector: string;
  accountId: string;
  /** 缺哪一项授权；平台没有说明时为 null。 */
  grant: string | null;
  documents: number;
}

/** 回答时没有算进去或可能不准的文档数量。 */
export interface LibraryCoverage {
  documents: number;
  notReady: number;
  missing: number;
  changed: number;
  /** 只登记了标题、没有逐篇整理的在线文档。 */
  listed: number;
  /** 读不到的在线文档，内容没有算进去；包括 unauthorized 里的。 */
  noAccess: number;
  /** 不是本人没有权限，是还没有授权 Mcode 读的；旧记录没有分开。 */
  unauthorized?: LibraryUnauthorized[];
  /** 回答时连不上、只能用以前整理的要点的连接器 id。 */
  offlineConnectors: string[];
  /** 这次统计过、但没有读全的表格份数；旧记录没有。 */
  incompleteTables?: number;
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
