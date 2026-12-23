import { INBOX_LIMITS, type InboxAutoReplyDraft, type InboxAutoReplyEdit } from "@mcode/shared";
import { z } from "zod";
import { isTimeZone, isWithinSchedule } from "./autoReplySchedule.js";
import type { ArrivedMessage } from "./hooks.js";
import type { JsonColumn } from "./jsonColumns.js";
import { normalizeForSearch } from "./searchText.js";

/** 固定自动回复什么时候回（收件箱 Spec 第 6 节）。 */

/** 只回复刚收到的；补拉到的旧消息不回。平台和本机的时钟差得比这还多时也不回。 */
const FRESH_MS = 10 * 60_000;
const MAX_NAME_CHARS = 50;
const MAX_KEYWORD_CHARS = 50;
const MAX_CONVERSATIONS = 200;
/** 比能保存的长得多；超过上限时要报 text-too-long，而不是说请求不对。 */
const MAX_TEXT_CHARS = 100_000;

export type AutoReplyConditions = Pick<InboxAutoReplyDraft, "scope" | "schedule" | "keywords">;

const id = z.string().min(1).max(200);
const timeOfDay = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

const conditionFields = {
  scope: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("all-direct") }),
    z.strictObject({
      kind: z.literal("conversations"),
      conversationIds: z.array(id).min(1).max(MAX_CONVERSATIONS).transform(unique),
    }),
  ]),
  schedule: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("always") }),
    z
      .strictObject({
        kind: z.literal("weekly"),
        days: z.array(z.int().min(0).max(6)).min(1).max(7).transform(unique),
        from: timeOfDay,
        to: timeOfDay,
        timeZone: z.string().max(100).refine(isTimeZone),
      })
      .refine(({ from, to }) => from !== to),
  ]),
  // 只有空白的词什么都匹配得上，等于没有限制，不能收。
  keywords: z
    .array(
      z
        .string()
        .trim()
        .max(MAX_KEYWORD_CHARS)
        .refine((word) => normalizeForSearch(word) !== ""),
    )
    .max(INBOX_LIMITS.maxKeywords)
    .transform(unique),
};

/** 读不懂时谁也不回，不能当作没有限制。 */
export const CONDITIONS: JsonColumn<AutoReplyConditions> = {
  name: "conditions",
  schema: z.object(conditionFields),
  empty: () => ({
    scope: { kind: "conversations", conversationIds: [] },
    schedule: { kind: "always" },
    keywords: [],
  }),
};

export const ruleEditSchema: z.ZodType<InboxAutoReplyEdit> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    ruleId: id.nullable(),
    rule: z.strictObject({
      ...conditionFields,
      name: z.string().trim().min(1).max(MAX_NAME_CHARS),
      accountId: id,
      text: z.string().max(MAX_TEXT_CHARS),
      intervalHours: z.int().min(INBOX_LIMITS.minIntervalHours).max(INBOX_LIMITS.maxIntervalHours),
    }),
  }),
  z.strictObject({ kind: z.literal("enable"), ruleId: id, revision: z.int() }),
  z.strictObject({ kind: z.literal("disable"), ruleId: id }),
  z.strictObject({ kind: z.literal("remove"), ruleId: id }),
]);

const READABLE_KINDS: ReadonlySet<string> = new Set(["text", "image", "file", "audio"]);

/**
 * 这条消息本身能不能自动回复，和有哪些规则无关：要是真人刚发来、读得出来、归进了事项的；群里要真的
 * @ 了本人，引用、回复他的消息和 @ 所有人都不算。分不清是不是真人的不回，卡片多半是机器人发的，也不回。
 */
export function isAnswerable(message: ArrivedMessage, now: number): boolean {
  return (
    !message.mine &&
    !message.recalled &&
    message.senderKind === "user" &&
    message.itemId !== null &&
    READABLE_KINDS.has(message.kind) &&
    message.text !== "" &&
    (message.conversationKind === "direct" || message.mentionedDirectly) &&
    isFresh(message.sentAt, now)
  );
}

export function isFresh(sentAt: number, now: number): boolean {
  return Math.abs(now - sentAt) <= FRESH_MS;
}

/** 时间段看的是回复的那一刻，不是对方发消息的时候。 */
export function matchesRule(
  { scope, schedule, keywords }: AutoReplyConditions,
  message: { conversationId: string; conversationKind: "direct" | "group"; text: string },
  now: number,
): boolean {
  const inScope =
    scope.kind === "all-direct"
      ? message.conversationKind === "direct"
      : scope.conversationIds.includes(message.conversationId);
  if (!inScope || !isWithinSchedule(schedule, now)) return false;
  const text = normalizeForSearch(message.text);
  return keywords.length === 0 || keywords.some((word) => text.includes(normalizeForSearch(word)));
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
