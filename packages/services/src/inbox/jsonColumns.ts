import type {
  ConnectorIssueCode,
  InboxDigest,
  InboxIssue,
  InboxIssueCode,
  InboxMessage,
  InboxTodo,
  LibraryCitation,
} from "@mcode/shared";
import { z } from "zod";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

export interface JsonColumn<T> {
  name: string;
  schema: z.ZodType<T>;
  empty(): T;
}

const text = z.string();
const nullableText = text.nullable();

/** 错误码只在同一个应用里读写，不逐个列举；界面遇到不认识的按通用说明显示。 */
const connectorIssue = z.object({
  code: text.transform((code) => code as ConnectorIssueCode),
  detail: text.optional(),
  traceId: text.optional(),
  retryAt: z.number().optional(),
});
const issue: z.ZodType<InboxIssue> = z.object({
  code: text.transform((code) => code as InboxIssueCode),
  connector: connectorIssue.optional(),
});
const todo: z.ZodType<InboxTodo> = z.object({
  text,
  due: nullableText,
  messageId: nullableText,
});
const citation: z.ZodType<LibraryCitation> = z.object({
  index: z.int().min(1),
  documentId: text,
  title: text,
  section: nullableText,
  anchor: nullableText,
  quote: nullableText,
  sourceUrl: nullableText,
  connector: text.optional(),
  verified: z.boolean(),
  sourceState: z.enum(["current", "changed", "missing", "no-access", "detached"]),
  sourceModifiedAt: z.number(),
});

export interface StoredQuote {
  /** 平台的消息 id；被引用的那条撤回时靠它找到这里。 */
  messageId: string | null;
  senderName: string | null;
  text: string;
}

const list = <T>(name: string, item: z.ZodType<T>): JsonColumn<T[]> => ({
  name,
  schema: z.array(item),
  empty: () => [],
});

export const ISSUE: JsonColumn<InboxIssue | null> = {
  name: "issue",
  schema: issue.nullable(),
  empty: () => null,
};
export const QUOTE: JsonColumn<StoredQuote | null> = {
  name: "quote",
  schema: z.object({ messageId: nullableText, senderName: nullableText, text }).nullable(),
  empty: () => null,
};
export const TODOS = list("todos", todo);
export const CITATIONS = list("citations", citation);
export const ATTACHMENTS = list<InboxMessage["attachments"][number]>(
  "attachments",
  z.object({ name: text, sizeBytes: z.number().nullable() }),
);
export const POINTS = list<InboxDigest["points"][number]>(
  "points",
  z.object({ text, aboutMe: z.boolean(), messageIds: z.array(text) }),
);

/** 读库里的 JSON 列。一列坏了按空处理，不让整个列表打不开；日志只记哪一列、哪一行。 */
export class JsonReader {
  constructor(private readonly logger: ServiceLogger) {}

  read<T>(column: JsonColumn<T>, value: string | null, id: string): T {
    if (value === null) return column.empty();
    try {
      const parsed = column.schema.safeParse(JSON.parse(value));
      if (parsed.success) return parsed.data;
    } catch {
      // 不是 JSON，和格式不对一样处理。
    }
    this.logger.warn(undefined, "inbox column unreadable", { column: column.name, id });
    return column.empty();
  }
}
