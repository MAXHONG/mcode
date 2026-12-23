import { plainLabel } from "@mcode/shared";
import { z } from "zod";
import { isWebUrl, MAX_URL_CHARS, parseInput } from "./inputSchemas.js";
import type { RemoteItem, RemoteScopeInput } from "./remote.js";
import { remoteFileName } from "./remoteStore.js";

/** 连接器登记的内容都来自平台，按不可信数据校验：标识不对的跳过，只用于显示的清理并截短。 */

const MAX_ID_CHARS = 1_000;
const MAX_PATH_CHARS = 2_000;
const MAX_NAME_CHARS = 200;
const MAX_SYNC_BATCH = 200;
const MAX_REPORTS = 1_000;

const identifier = z.string().min(1).max(MAX_ID_CHARS);
const displayUrl = z
  .string()
  .nullable()
  .transform((url) => (url && url.length <= MAX_URL_CHARS && isWebUrl(url) ? url : null));

const accountFields = { connector: identifier, accountId: identifier };
const readPolicy = z.enum(["auto", "listed"]);

export const accountSchema = z.object(accountFields);
export const readPolicySchema = readPolicy;
export const identifiersSchema = z.array(identifier);

export const scopeInputSchema: z.ZodType<RemoteScopeInput> = z.object({
  ...accountFields,
  remoteId: identifier,
  name: z.string().transform((name) => plainLabel(name, MAX_NAME_CHARS)),
  url: displayUrl,
  readPolicy,
});

const itemSchema: z.ZodType<RemoteItem> = z.object({
  remoteId: identifier,
  remoteType: identifier,
  title: z.string().transform(remoteFileName),
  url: displayUrl,
  format: z.enum(["markdown", "text", "html", "csv", "docx", "xlsx", "pdf"]),
  version: identifier,
  modifiedAt: z.number().int().min(0),
  sizeBytes: z.number().int().min(0).optional(),
  path: z.string().transform((path) => plainLabel(path, MAX_PATH_CHARS)),
  unreadable: z.literal(true).optional(),
});
const batchSchema = z.array(z.unknown()).max(MAX_SYNC_BATCH);

/** 逐篇校验：一篇不合格时其余的照常登记，只记下有几篇。 */
export function parseItems(batch: unknown): { items: RemoteItem[]; invalid: number } {
  const parsed = parseInput(batchSchema, batch).map((item) => itemSchema.safeParse(item));
  const items = parsed.flatMap(({ data }) => (data ? [data] : []));
  return { items, invalid: parsed.length - items.length };
}

export const reportsSchema = z
  .array(
    z.object({
      ...accountFields,
      remoteId: identifier,
      remoteType: z.string(),
      state: z.enum(["present", "removed", "no-access"]),
      issue: z.enum(["source-forbidden", "source-restricted"]).optional(),
    }),
  )
  .max(MAX_REPORTS);
