import type { InboxCategory, InboxConversationMode, InboxConversationRef } from "@mcode/shared";

/** 事项的规则（收件箱 Spec 第 4 节）。没有模型、还没有整理时只靠它们。 */

/** 群里同一个人接着说的，隔多久之内算同一件事。 */
export const FOLLOW_UP_MS = 30 * 60_000;
/** 已经处理完的，对方隔多久之内再来消息算同一件事。 */
export const REOPEN_MS = 24 * 60 * 60_000;

interface RuleConversation {
  mode: InboxConversationMode;
  kind: InboxConversationRef["kind"];
}

interface RuleMessage {
  sender_kind: "user" | "app" | "unknown";
  mentions_me: number;
  mentions_all: number;
}

/** 这条消息本身要不要变成事项。 */
export function isRelevant(conversation: RuleConversation, message: RuleMessage): boolean {
  if (conversation.mode !== "auto") return conversation.mode === "followed";
  return conversation.kind === "direct" || message.mentions_me === 1 || message.mentions_all === 1;
}

export function ruleCategory(
  conversation: RuleConversation,
  message: RuleMessage,
  fromAgent: boolean,
): InboxCategory {
  // 已添加的智能体在单聊里多半是在答本人的提问，没有人在等答复。
  if (fromAgent && conversation.kind === "direct") return "other";
  // 平台没有说明发送人是谁时按真人算，宁可多提醒。
  const fromPerson = conversation.kind === "direct" && message.sender_kind !== "app";
  if (fromPerson || message.mentions_me === 1) return "reply";
  return message.mentions_all === 1 ? "info" : "other";
}

const URGENCY: Record<InboxCategory, number> = { reply: 3, action: 2, info: 1, other: 0 };

/** 一个事项里有好几条时，按最需要本人处理的那条算。 */
export function moreUrgent(a: InboxCategory, b: InboxCategory): InboxCategory {
  return URGENCY[a] >= URGENCY[b] ? a : b;
}
