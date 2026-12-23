import type { InboxConversationRef, InboxIssue } from "./contract.js";

/** 固定自动回复规则。文字由用户写好，AI 不参与。规则见收件箱 Spec 第 6 节。 */
export interface InboxAutoReplyRule extends InboxAutoReplyDraft {
  id: string;
  enabled: boolean;
  /** 因为发送结果不确定、次数超限或账号失效被系统停用；用户重新开启后清空。 */
  stopped: InboxIssue | null;
  /** 最近一次不知道有没有发出、用户还没有核对的自动回复；没有时为 null。 */
  uncertain: { conversation: InboxConversationRef; itemId: string; sentAt: number } | null;
  /** scope 里选定的会话，用来显示名称；本机已经没有的不在里面。 */
  conversations?: InboxConversationRef[];
  sentCount: number;
  lastSentAt: number | null;
  updatedAt: number;
}

export interface InboxAutoReplyDraft {
  name: string;
  accountId: string;
  /** 选定的会话里，群聊只回复 @ 了本人的消息。 */
  scope: { kind: "all-direct" } | { kind: "conversations"; conversationIds: string[] };
  schedule: InboxAutoReplySchedule;
  /** 含有其中任意一个才回复；为空时都回复。 */
  keywords: string[];
  text: string;
  /** 同一个会话隔多久才能再回一次。 */
  intervalHours: number;
}

/** days：0 是星期日。to 早于 from 时跨过零点；timeZone 是用户保存规则时所在的时区。 */
export type InboxAutoReplySchedule =
  | { kind: "always" }
  | { kind: "weekly"; days: number[]; from: string; to: string; timeZone: string };

export type InboxAutoReplyEdit =
  /** 新建或修改；修改后要重新开启。 */
  | { kind: "save"; ruleId: string | null; rule: InboxAutoReplyDraft }
  /** revision 是用户确认时看到的 updatedAt，变了就要重新确认。 */
  | { kind: "enable"; ruleId: string; revision: number }
  | { kind: "disable"; ruleId: string }
  | { kind: "remove"; ruleId: string };
