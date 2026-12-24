import {
  ASSISTANT_LIMITS,
  type AssistantDecision,
  type AssistantSendInput,
  ConnectorError,
} from "@mcode/shared";
import { z } from "zod";

/** 所有入参都来自界面，按不可信数据校验；不合格统一抛 invalid-request，不带原值。 */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ConnectorError("invalid-request");
  return parsed.data;
}

const id = z.string().min(1).max(200);
const url = z.url({ protocol: /^https?$/u }).max(4_000);

export const threadSchema: z.ZodType<{ threadId: string }> = z.strictObject({ threadId: id });

export const listThreadsSchema: z.ZodType<{ libraryId?: string; url?: string; limit: number }> =
  z.strictObject({
    libraryId: id.optional(),
    // 和 pageSchema 一样，网页停在哪里都会来问。
    url: z.string().max(20_000).optional(),
    limit: z.int().min(1).max(200),
  });

export const sendSchema: z.ZodType<AssistantSendInput> = z.strictObject({
  requestId: id,
  threadId: id.nullable(),
  text: z
    .string()
    .max(ASSISTANT_LIMITS.textChars)
    .refine((text) => text.trim() !== ""),
  documents: z
    .array(z.union([z.strictObject({ url }), z.strictObject({ libraryId: id })]))
    .max(ASSISTANT_LIMITS.documents),
});

export const decideSchema: z.ZodType<AssistantDecision> = z.strictObject({
  taskId: id,
  cardId: id,
  digest: id,
  accepted: z.array(id).max(500),
});

export const taskSchema: z.ZodType<{ taskId: string }> = z.strictObject({ taskId: id });

export const stopSchema: z.ZodType<{ taskId: string; forGood?: true }> = z.strictObject({
  taskId: id,
  forGood: z.literal(true).optional(),
});

export const undoSchema: z.ZodType<{
  requestId: string;
  taskId: string;
  way: "values" | "version";
  changeIds?: string[];
}> = z.union([
  z.strictObject({
    requestId: id,
    taskId: id,
    way: z.literal("values"),
    changeIds: z.array(id).min(1).max(ASSISTANT_LIMITS.places).optional(),
  }),
  z.strictObject({ requestId: id, taskId: id, way: z.literal("version") }),
]);

export const rowsSchema: z.ZodType<{ rowsId: string }> = z.strictObject({ rowsId: id });

export const libraryIdSchema: z.ZodType<{ libraryId: string }> = z.strictObject({ libraryId: id });

export const listChangesSchema: z.ZodType<
  { taskId: string } | { itemId: string } | { libraryId: string }
> = z.union([taskSchema, z.strictObject({ itemId: id }), libraryIdSchema]);

export const resolveChangesSchema: z.ZodType<{ changeIds: string[]; applied: boolean }> =
  z.strictObject({
    changeIds: z.array(id).min(1).max(ASSISTANT_LIMITS.places),
    applied: z.boolean(),
  });

export const clearOriginalsSchema: z.ZodType<{ taskId: string } | { all: true }> = z.union([
  taskSchema,
  z.strictObject({ all: z.literal(true) }),
]);

export const documentsQuerySchema: z.ZodType<{ query: string }> = z.strictObject({
  query: z.string().max(ASSISTANT_LIMITS.textChars),
});

export const recentSchema: z.ZodType<{ enabled: boolean }> = z.strictObject({
  enabled: z.boolean(),
});

export const pageSchema: z.ZodType<{ url: string; accountId?: string }> = z.strictObject({
  // 网页停在哪里都会来问，不是网址的回答“认不出”，不当成请求不对。
  url: z.string().max(20_000),
  accountId: id.optional(),
});
