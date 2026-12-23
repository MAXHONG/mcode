import {
  INBOX_LIMITS,
  type InboxConversationMode,
  type InboxDigestInput,
  type InboxDraftEdit,
  InboxError,
  type InboxItemEdit,
  type InboxListInput,
  type InboxSendInput,
  type InboxSettings,
} from "@mcode/shared";
import { z } from "zod";
import type { ConversationQuery } from "./conversationStore.js";
import { settingsFields } from "./settingsStore.js";

/** 所有入参都来自界面、浏览器或手机，按不可信数据校验；不合格统一抛 invalid-request，不带原值。 */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new InboxError("invalid-request");
  return parsed.data;
}

const MAX_LIST_LIMIT = 200;
const MAX_DIGEST_MS = INBOX_LIMITS.maxDigestDays * 24 * 60 * 60_000;
/** 比能发送的长得多；超过发送上限时要报 text-too-long，而不是说请求不对。 */
const MAX_TEXT_CHARS = 100_000;

const id = z.string().min(1).max(200);
const time = z.int().min(0);
const page = {
  query: z.string().max(INBOX_LIMITS.maxQueryChars).optional(),
  limit: z.int().min(1).max(MAX_LIST_LIMIT).default(INBOX_LIMITS.pageSize),
  offset: z.int().min(0).default(0),
};
const category = z.enum(["reply", "action", "info", "other"] as const);

export const listItemsSchema: z.ZodType<InboxListInput & { limit: number; offset: number }> =
  z.strictObject({
    view: z.enum(["open", "snoozed", "finished"] as const),
    category: category.optional(),
    accountId: id.optional(),
    ...page,
  });

export const getItemSchema: z.ZodType<{ itemId: string; before?: string }> = z.strictObject({
  itemId: id,
  before: id.optional(),
});

export const itemEditSchema: z.ZodType<InboxItemEdit> = z.discriminatedUnion("kind", [
  z.strictObject({ itemId: id, kind: z.literal("category"), category }),
  z.strictObject({
    itemId: id,
    kind: z.literal("status"),
    status: z.enum(["open", "done", "ignored"] as const),
  }),
  z.strictObject({ itemId: id, kind: z.literal("snooze"), until: time }),
  z.strictObject({ itemId: id, kind: z.literal("seen") }),
]);

export const draftEditSchema: z.ZodType<InboxDraftEdit> = z.discriminatedUnion("kind", [
  z.strictObject({
    itemId: id,
    kind: z.literal("write"),
    instruction: z
      .string()
      .max(INBOX_LIMITS.maxInstructionChars)
      .nullable()
      .transform((text) => text?.trim() || null),
  }),
  z.strictObject({
    itemId: id,
    kind: z.literal("save"),
    draftId: id.nullable(),
    revision: z.int().min(0),
    text: z.string().max(MAX_TEXT_CHARS),
  }),
  z.strictObject({ itemId: id, kind: z.literal("discard"), draftId: id }),
]);

export const sendInputSchema: z.ZodType<InboxSendInput> = z.strictObject({
  requestId: id,
  itemId: id,
  draftId: id,
  draftRevision: z.int().min(0),
  text: z.string().max(MAX_TEXT_CHARS),
  lastMessageId: id,
  contentRevision: z.int().min(0),
});

export const resolveSendSchema: z.ZodType<{ requestId: string; delivered: boolean }> =
  z.strictObject({ requestId: id, delivered: z.boolean() });

export const listConversationsSchema: z.ZodType<ConversationQuery> = z.strictObject({
  accountId: id.optional(),
  filter: z.enum(["followed", "muted", "unreadable"] as const).optional(),
  ...page,
});

export const conversationEditSchema: z.ZodType<{
  conversationId: string;
  mode: InboxConversationMode;
}> = z.strictObject({
  conversationId: id,
  mode: z.enum(["auto", "followed", "muted"] as const),
});

export const digestInputSchema: z.ZodType<InboxDigestInput> = z
  .strictObject({ conversationId: id, from: time, to: time })
  .refine(({ from, to }) => from < to && to - from <= MAX_DIGEST_MS);

export const listDigestsSchema: z.ZodType<{ conversationId?: string; limit: number }> =
  z.strictObject({
    conversationId: id.optional(),
    limit: page.limit,
  });

export const digestIdSchema: z.ZodType<{ digestId: string }> = z.strictObject({ digestId: id });

export const settingsEditSchema: z.ZodType<Partial<InboxSettings>> = z
  .strictObject(settingsFields)
  .partial();
