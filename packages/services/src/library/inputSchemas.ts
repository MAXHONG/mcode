import { isAbsolute } from "node:path";
import {
  LIBRARY_LIMITS,
  type LibraryDate,
  LibraryError,
  parseLibraryDate,
  type LibraryPointEdit,
  type LibraryRuleEdit,
  type LibrarySettings,
} from "@mcode/shared";
import { z } from "zod";

/** 所有入参都来自界面或浏览器，按不可信数据校验；不合格统一抛 invalid-request，不带原值。 */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new LibraryError("invalid-request");
  return parsed.data;
}

const MAX_LABEL_CHARS = 100;
export const MAX_URL_CHARS = 2_048;
const MAX_IDS = 1_000;
const MAX_LIST_LIMIT = 200;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const label = z
  .string()
  .trim()
  .max(MAX_LABEL_CHARS)
  .nullable()
  .transform((value) => value || null);

const dateText = z
  .string()
  .max(MAX_LABEL_CHARS)
  .nullable()
  .transform((value, context): LibraryDate | null => {
    if (!value?.trim()) return null;
    const date = parseLibraryDate(value);
    if (date) return date;
    context.addIssue({ code: "custom", message: "unrecognized date" });
    return z.NEVER;
  });

const webUrl = z
  .string()
  .trim()
  .max(MAX_URL_CHARS)
  .nullable()
  .transform((value) => value || null)
  .refine((value) => value === null || isWebUrl(value));

export function isWebUrl(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" || url?.protocol === "http:";
}

export const idSchema = z.string().min(1).max(200);
export const idsSchema = z.array(idSchema).max(MAX_IDS);

export const importPathsSchema = z
  .array(
    z
      .string()
      .min(1)
      .refine((path) => isAbsolute(path) && !path.includes("\0")),
  )
  .min(1);

const listFields = {
  query: z.string().max(LIBRARY_LIMITS.maxQueryChars).optional(),
  status: z
    .enum([
      "listed",
      "queued",
      "reading",
      "ready",
      "partial",
      "failed",
      "attention",
      "no-access",
    ] as const)
    .optional(),
  department: z.string().max(MAX_LABEL_CHARS).optional(),
  docType: z.string().max(MAX_LABEL_CHARS).optional(),
  starredOnly: z.boolean().optional(),
  connector: z.string().min(1).max(MAX_LABEL_CHARS).optional(),
  sourceScopeId: z.string().min(1).max(MAX_LABEL_CHARS).optional(),
  limit: z.int().min(1).max(MAX_LIST_LIMIT).default(50),
  offset: z.int().min(0).default(0),
};

export const listSchema = z.object(listFields).strict();

const scopeFields = {
  from: isoDate.nullish(),
  to: isoDate.nullish(),
  department: z.string().max(MAX_LABEL_CHARS).nullish(),
  documentIds: z.array(idSchema).max(MAX_IDS).readonly().optional(),
};

const terms = z.array(z.string().max(LIBRARY_LIMITS.maxQueryChars)).max(50).readonly();

/** 下面三个用于问答一侧：条件由模型给出，同样要校验。没有权限读的文档不参与回答。 */
export const catalogListSchema = z
  .object({ ...listFields, ...scopeFields })
  .strict()
  .transform((query) => ({ ...query, readableOnly: true }));

export const pointQuerySchema = z
  .object({
    ...scopeFields,
    terms: terms.default([]),
    match: z.enum(["all", "any"]).default("any"),
    limit: z.int().min(1).max(1_000),
    offset: z.int().min(0).default(0),
  })
  .strict();

export const originalSearchSchema = z
  .object({
    ...scopeFields,
    terms,
    platformTerms: terms.optional(),
    limit: z.int().min(1).max(1_000),
  })
  .strict();

export type ListQuery = Omit<z.output<typeof catalogListSchema>, "readableOnly"> & {
  readableOnly?: boolean;
};
export type PointQuery = z.output<typeof pointQuerySchema>;
export type ScopeQuery = Pick<ListQuery, "from" | "to" | "department" | "documentIds">;

export const uploadSchema = z
  .object({
    uploadId: idSchema.nullable(),
    fileName: z.string().min(1).max(255).refine(isPlainFileName),
    totalBytes: z.int().min(0),
    offset: z.int().min(0),
    cancel: z.boolean().optional(),
  })
  .strict();

/** 只接受文件名本身：路径分隔符和控制字符一律拒绝，不替用户改写。 */
function isPlainFileName(name: string): boolean {
  return !/[/\\\p{Cc}]/u.test(name) && name.trim() !== "" && name !== "." && name !== "..";
}

export const documentPatchSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(LIBRARY_LIMITS.maxTitleChars).optional(),
    summary: z.string().trim().max(LIBRARY_LIMITS.maxSummaryChars).optional(),
    docType: label.optional(),
    department: label.optional(),
    date: dateText.optional(),
    keywords: z
      .array(z.string().trim().min(1).max(MAX_LABEL_CHARS))
      .max(LIBRARY_LIMITS.maxKeywords)
      .transform((keywords) => [...new Set(keywords)])
      .optional(),
    sourceUrl: webUrl.optional(),
    starred: z.boolean().optional(),
  })
  .strict();

type PointEdit =
  | (Omit<Extract<LibraryPointEdit, { kind: "save" }>, "date"> & { date: LibraryDate | null })
  | Extract<LibraryPointEdit, { kind: "remove" }>;

export const pointEditSchema: z.ZodType<PointEdit> = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("save"),
      documentId: idSchema,
      pointId: idSchema.nullable(),
      text: z.string().trim().min(1).max(LIBRARY_LIMITS.maxPointChars),
      date: dateText,
      department: label,
    })
    .strict(),
  z.object({ kind: z.literal("remove"), documentId: idSchema, pointId: idSchema }).strict(),
]);

export const ruleEditSchema: z.ZodType<LibraryRuleEdit> = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("save"),
      ruleId: idSchema.nullable(),
      text: z.string().trim().min(1).max(LIBRARY_LIMITS.maxRuleChars),
    })
    .strict(),
  z.object({ kind: z.literal("remove"), ruleId: idSchema }).strict(),
]);

const modelRef = z
  .object({ providerId: z.string().trim().min(1), modelId: z.string().trim().min(1) })
  .strict()
  .nullable();

export const settingsSchema: z.ZodType<LibrarySettings> = z
  .object({ readerModel: modelRef, answerModel: modelRef })
  .strict();

export const originalInputSchema = z
  .object({ documentId: idSchema, anchor: z.string().max(500).nullish() })
  .strict();
