import { z } from "zod";

/** 模型输出的格式。缺字段、类型不对时能不丢的就不丢，坏的一条不影响其他条。 */

const looseText = z.union([z.string(), z.number()]).transform((value) => String(value).trim());
const requiredText = looseText.pipe(z.string().min(1));
const optionalText = looseText
  .nullish()
  .catch(null)
  .transform((value) => value || null);
/** 没有给或不是数组时为 null。 */
const optionalList = z.array(z.unknown()).nullish().catch(null);
const labels = optionalList.transform(toLabels);
const flag = z.boolean().catch(false);

const todoSchema = z.object({
  text: requiredText,
  message: optionalText,
  due: optionalText,
  dueWords: optionalText,
});
export type TodoReply = z.infer<typeof todoSchema>;

const pointSchema = z.object({ text: requiredText, aboutMe: flag, messages: labels });
export type PointReply = z.infer<typeof pointSchema>;

const mergedSchema = z.object({ text: requiredText, aboutMe: flag, from: labels });
export type MergedReply = z.infer<typeof mergedSchema>;

export const triageReplySchema = z.object({
  category: z.enum(["reply", "action", "info", "other"]),
  summary: requiredText,
  todos: listOf(todoSchema),
  question: optionalText,
});

export const draftReplySchema = z.object({ text: requiredText });

export const digestReplySchema = z.object({
  points: requiredListOf(pointSchema),
  todos: listOf(todoSchema),
});

export const mergeReplySchema = z.object({
  points: requiredListOf(mergedSchema),
  todos: listOf(mergedSchema),
});

function listOf<T>(item: z.ZodType<T>) {
  return optionalList.transform((values) => keepValid(values ?? [], item));
}

/** 必须是数组：什么都没写和“没有要点”是两回事。 */
function requiredListOf<T>(item: z.ZodType<T>) {
  return z.array(z.unknown()).transform((values) => keepValid(values, item));
}

/** 逐条校验，坏的丢掉。 */
function keepValid<T>(values: readonly unknown[], item: z.ZodType<T>): T[] {
  return values.flatMap((value) => item.safeParse(value).data ?? []);
}

function toLabels(values: unknown[] | null | undefined): string[] {
  return (values ?? []).flatMap((value) => looseText.safeParse(value).data ?? []);
}
