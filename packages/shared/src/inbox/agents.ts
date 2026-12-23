import type { InboxIssue } from "./contract.js";

/** 向公司里的机器人、数字员工提问（实验）。规则见收件箱 Spec 第 8 节。 */
export interface AgentCandidate {
  agentId: string;
  name: string;
  /** 平台编号，用来区分同名的。 */
  code: string | null;
  added: boolean;
}

/** 用户选定并保存的机器人。 */
export interface AgentContact {
  id: string;
  accountId: string;
  connectorId: string;
  name: string;
  code: string | null;
  lastAskedAt: number | null;
}

export type AgentAnswerState =
  | "sending"
  /** 不知道问题有没有发出，不会自动重发。 */
  | "send-unknown"
  | "send-failed"
  | "waiting"
  | "answering"
  | "answered"
  /** 平台没有给状态，一段时间没有变化。 */
  | "looks-answered"
  | "no-reply"
  | "failed"
  | "needs-confirm";

export interface AgentQuestion {
  id: string;
  contactId: string;
  text: string;
  askedAt: number;
  state: AgentAnswerState;
  issue: InboxIssue | null;
  replies: AgentReply[];
  /** 还在自动查询回复。停止之后用户可以再查。 */
  checking: boolean;
  /**
   * 问这个的时候，前面不久发出去的问题还有没答完的。平台不说回的是哪一个，下面的回复可能是答前面的，
   * 界面要写明。
   */
  previousUnanswered: boolean;
}

export interface AgentReply {
  id: string;
  sentAt: number;
  text: string;
  /** false 表示回复是卡片等读不到的内容，要到平台里看。 */
  readable: boolean;
}

export interface AgentAskInput {
  /** 打开确认框时生成；重复调用返回同一个问题，不会再发。 */
  requestId: string;
  contactId: string;
  text: string;
}
