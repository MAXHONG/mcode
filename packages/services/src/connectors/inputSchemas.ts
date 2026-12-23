import {
  type ConnectorAccountEdit,
  type ConnectorAddSourcesInput,
  type ConnectorBrowseInput,
  ConnectorError,
  type ConnectorLoginInput,
  type ConnectorLoginSubmission,
  type ConnectorRemovalTarget,
  type ConnectorSourceEdit,
} from "@mcode/shared";
import { z } from "zod";

/** 所有入参都来自界面或浏览器，按不可信数据校验；不合格统一抛 invalid-request，不带原值。 */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ConnectorError("invalid-request");
  return parsed.data;
}

const MAX_URL_CHARS = 8_192;
const MAX_NAME_CHARS = 500;
const MAX_FIELD_CHARS = 4_096;
const MAX_SOURCES = 50;
const MAX_DOCUMENTS = 1_000;

const id = z.string().min(1).max(200);
/** 连接器自己编码的 id 和分页位置，原样传回，只限制长度。 */
const opaque = z.string().min(1).max(4_096);
const readPolicy = z.enum(["auto", "listed"] as const);
const disposal = z.enum(["remove", "keep"] as const);
const webUrl = z.string().max(MAX_URL_CHARS).refine(isWebUrl);

export function isWebUrl(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" || url?.protocol === "http:";
}

export const accountSchema = z.object({ accountId: id }).strict();
export const loginSchema = z.object({ loginId: id }).strict();

export const loginInputSchema: z.ZodType<ConnectorLoginInput> = z
  .object({
    connectorId: id,
    accountId: id.nullable(),
    grants: z
      .array(id)
      .min(1)
      .max(50)
      .transform((grants) => [...new Set(grants)]),
  })
  .strict();

export const submissionSchema: z.ZodType<ConnectorLoginSubmission> = z.discriminatedUnion("kind", [
  z
    .object({ loginId: id, kind: z.literal("callback"), url: z.string().max(MAX_URL_CHARS) })
    .strict(),
  z
    .object({
      loginId: id,
      kind: z.literal("form"),
      values: z.record(id, z.string().max(MAX_FIELD_CHARS)),
    })
    .strict(),
  z.object({ loginId: id, kind: z.literal("confirm") }).strict(),
]);

export const browseSchema: z.ZodType<ConnectorBrowseInput> = z.discriminatedUnion("kind", [
  z.object({ accountId: id, kind: z.literal("list"), cursor: opaque.nullable() }).strict(),
  z
    .object({ accountId: id, kind: z.literal("link"), url: z.string().trim().pipe(webUrl) })
    .strict(),
]);

export const addSourcesSchema: z.ZodType<ConnectorAddSourcesInput> = z
  .object({
    accountId: id,
    sources: z
      .array(
        z
          .object({
            remoteId: opaque,
            name: z.string().trim().min(1).max(MAX_NAME_CHARS),
            url: webUrl.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_SOURCES),
    readPolicy,
  })
  .strict();

export const sourceEditSchema: z.ZodType<ConnectorSourceEdit> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read-policy"), sourceId: id, readPolicy }).strict(),
  z.object({ kind: z.literal("read-all"), sourceId: id }).strict(),
  z.object({ kind: z.literal("remove"), sourceId: id, documents: disposal }).strict(),
]);

export const accountEditSchema: z.ZodType<ConnectorAccountEdit> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pause"), accountId: id, paused: z.boolean() }).strict(),
  z.object({ kind: z.literal("platform-search"), accountId: id, enabled: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal("monthly-budget"),
      accountId: id,
      calls: z.int().min(1).max(100_000_000).nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("restore-documents"),
      accountId: id,
      remoteIds: z.array(opaque).min(1).max(MAX_DOCUMENTS),
    })
    .strict(),
  z.object({ kind: z.literal("sign-out"), accountId: id }).strict(),
  z.object({ kind: z.literal("remove"), accountId: id, documents: disposal }).strict(),
]);

export const removalSchema: z.ZodType<ConnectorRemovalTarget> = z.union([
  z.object({ sourceId: id }).strict(),
  accountSchema,
]);
