import { type AgentAskInput, INBOX_LIMITS } from "@mcode/shared";
import { z } from "zod";

/** 问智能体的入参，用 inputSchemas.ts 的 parseInput 校验。 */

const DEFAULT_QUESTIONS = 20;
const MAX_QUESTIONS = 200;
/** 比能发送的长得多；超过发送上限时要报 text-too-long，而不是说请求不对。 */
const MAX_TEXT_CHARS = 100_000;

const id = z.string().min(1).max(200);

export const agentSearchSchema: z.ZodType<{ accountId: string; query: string }> = z.strictObject({
  accountId: id,
  query: z.string().trim().min(1).max(INBOX_LIMITS.maxQueryChars),
});

export const agentIdSchema: z.ZodType<{ accountId: string; agentId: string }> = z.strictObject({
  accountId: id,
  agentId: id,
});

export const contactIdSchema: z.ZodType<{ contactId: string }> = z.strictObject({ contactId: id });

export const listQuestionsSchema: z.ZodType<{ contactId: string; limit: number; offset: number }> =
  z.strictObject({
    contactId: id,
    limit: z.int().min(1).max(MAX_QUESTIONS).default(DEFAULT_QUESTIONS),
    offset: z.int().min(0).default(0),
  });

export const askSchema: z.ZodType<AgentAskInput> = z.strictObject({
  requestId: id,
  contactId: id,
  text: z.string().max(MAX_TEXT_CHARS),
});

export const checkSchema: z.ZodType<{ questionId: string; active: boolean }> = z.strictObject({
  questionId: id,
  active: z.boolean(),
});

export const resolveQuestionSchema: z.ZodType<{ questionId: string; delivered: boolean }> =
  z.strictObject({ questionId: id, delivered: z.boolean() });
