import type { LibraryFileFormat } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorDocumentCheck, ConnectorSourceOffer } from "#src/connectors/driver.js";
import type { RemoteFacts, RemoteItem, RemoteSheet } from "#src/library/remote.js";
import { PROTOCOL_LIMITS } from "./limits.js";
import {
  cleanLine,
  cleanText,
  count,
  cursor,
  identifier,
  line,
  link,
  requiredLine,
  text,
  timestamp,
} from "./wireText.js";

const MAX_NAME_CHARS = 200;
const MAX_TITLE_CHARS = 500;
const MAX_PATH_CHARS = 2_000;
const MAX_CELL_CHARS = 100_000;
const MAX_FILE_PATH_CHARS = 1_000;

const FORMATS = [
  "markdown",
  "text",
  "html",
  "csv",
  "docx",
  "xlsx",
  "pdf",
] as const satisfies readonly LibraryFileFormat[];
const format = z.enum(FORMATS);
const UNTITLED = "未命名文档";

interface WirePageResult<T> {
  items: T[];
  nextCursor?: string;
  complete?: true;
}

/** 一页。还有下一页和已经列完必须说清楚是哪一种，两个都没有或都有都不能当作列完了。 */
export function pageOf<T, Extra extends z.ZodRawShape>(item: z.ZodType<T>, extra: Extra) {
  return z
    .object({
      ...extra,
      items: z.array(item).max(PROTOCOL_LIMITS.maxPageItems),
      nextCursor: cursor.optional(),
      complete: z.literal(true).optional(),
    })
    .refine((page) => {
      const { nextCursor, complete } = page as WirePageResult<T>;
      return (nextCursor === undefined) !== (complete === undefined);
    });
}

export const sourceSchema: z.ZodType<ConnectorSourceOffer> = z.object({
  remoteId: identifier,
  kind: z.enum(["library", "folder", "document"]),
  name: requiredLine(MAX_NAME_CHARS),
  url: link,
  detail: line(MAX_NAME_CHARS)
    .nullable()
    .transform((detail) => detail || null),
  personal: z.literal(true).optional(),
});

export const itemSchema: z.ZodType<RemoteItem> = z
  .object({
    remoteId: identifier,
    remoteType: identifier,
    title: line(MAX_TITLE_CHARS).transform((title) => title || UNTITLED),
    url: link,
    format: z.string(),
    version: identifier,
    modifiedAt: timestamp,
    sizeBytes: count.optional(),
    path: line(MAX_PATH_CHARS),
    unreadable: z.literal(true).optional(),
  })
  .transform(({ format: given, ...item }) => {
    const known = FORMATS.find((name) => name === given);
    // 我们读不了的格式照样登记标题和链接；format 这时只用来占位。
    return known
      ? { ...item, format: known }
      : { ...item, format: "text" as const, unreadable: true as const };
  });

export const checksSchema: z.ZodType<{ items: ConnectorDocumentCheck[] }> = z.object({
  items: z
    .array(
      z.object({
        remoteId: identifier,
        state: z.enum(["present", "removed", "no-access"]),
        restricted: z.boolean().optional(),
      }),
    )
    .max(PROTOCOL_LIMITS.maxPageItems),
});

export const foundSchema = z.object({ remoteIds: z.array(identifier) });

/** 单元格可能有几十万个，逐个建立校验对象太慢，直接遍历。 */
const rows = z
  .custom<string[][]>(
    (value) =>
      Array.isArray(value) &&
      value.every(
        (row) => Array.isArray(row) && row.every((cell: unknown) => typeof cell === "string"),
      ),
  )
  .transform((value) => value.map((row) => row.map((cell) => cleanText(cell, MAX_CELL_CHARS))));

const index = z.int().min(0);
const sheetSchema: z.ZodType<RemoteSheet> = z
  .object({
    name: z.string().transform((name) => cleanLine(name, MAX_NAME_CHARS)),
    columns: z.array(line(MAX_TITLE_CHARS)).optional(),
    rows,
    rowNumbers: z.array(z.int().min(1)).optional(),
    merges: z.array(z.object({ top: index, bottom: index, left: index, right: index })).optional(),
    hiddenRows: z.array(index).optional(),
    hidden: z.boolean().optional(),
    truncated: z.boolean(),
  })
  // 行号对不上时，回答里标的出处会指到别的行。
  .refine(({ rows: { length }, rowNumbers }) => !rowNumbers || rowNumbers.length === length);

const facts = {
  version: identifier,
  modifiedAt: timestamp,
  title: line(MAX_TITLE_CHARS)
    .transform((title) => title || undefined)
    .optional(),
  unreadParts: count.optional(),
};

/** 打开一篇的结果；file 还没有读出内容，path 相对私有目录。 */
export type OpenedDocument = RemoteFacts &
  (
    | { kind: "not-modified" }
    | { kind: "text"; format: "markdown" | "html" | "text"; text: string }
    | { kind: "sheets"; sheets: RemoteSheet[] }
    | { kind: "file"; format: LibraryFileFormat; path: string }
  );

export const openedSchema: z.ZodType<OpenedDocument> = z.discriminatedUnion("kind", [
  z.object({ ...facts, kind: z.literal("not-modified") }),
  z.object({
    ...facts,
    kind: z.literal("text"),
    format: z.enum(["markdown", "html", "text"]),
    text: text(PROTOCOL_LIMITS.maxLineBytes),
  }),
  z.object({ ...facts, kind: z.literal("sheets"), sheets: z.array(sheetSchema) }),
  z.object({
    ...facts,
    kind: z.literal("file"),
    format,
    path: z.string().min(1).max(MAX_FILE_PATH_CHARS),
  }),
]);
