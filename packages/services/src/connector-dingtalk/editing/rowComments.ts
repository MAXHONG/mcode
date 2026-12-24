import { ConnectorError } from "@mcode/shared";
import type { DocumentComment, EditPage } from "../../connectors/editingData.js";
import {
  freshCursor,
  isObject,
  type JsonObject,
  optionalText,
  requireId,
  requireList,
  requireObject,
} from "../shape.js";
import {
  type CommentEntry,
  type CommentId,
  type CommentThread,
  toComment,
} from "./commentThread.js";
import type { EditScope } from "./scope.js";

/** AI 表格一条记录的评论。评论和回复混在一起给，要全部读完才拼得出一条评论。 */
const COMMENTS_PER_PAGE = 100;
/** 平台按整份文档翻页再挑出这条记录的，很多页可能都是空的；到这里还没翻完就如实说没有读全。 */
const MAX_PAGES = 20;

type RowCommentId = Extract<CommentId, { in: "row" }>;
type Row = Pick<RowCommentId, "tableId" | "recordId">;

export async function readRowComments(
  scope: EditScope,
  row: { gridId: string; rowId: string },
): Promise<EditPage<DocumentComment>> {
  const { threads, unread } = await readThreads(scope, {
    tableId: row.gridId,
    recordId: row.rowId,
  });
  return { items: threads.map(toComment), nextCursor: null, unread };
}

export async function readRowThread(
  scope: EditScope,
  id: RowCommentId,
): Promise<CommentThread | null> {
  const { threads } = await readThreads(scope, id);
  return threads.find((thread) => thread.first.key === id.key) ?? null;
}

async function readThreads(
  scope: EditScope,
  row: Row,
): Promise<{ threads: CommentThread[]; unread: number }> {
  const { sources, complete } = await readSources(scope, row);
  const self = await scope.self();
  const topics = Map.groupBy(sources, (source) => requireId(source, "topicId"));
  const threads = [...topics].flatMap(([topicId, entries]) => {
    const ordered = entries.toSorted((left, right) => timeOf(left) - timeOf(right));
    const root = ordered.find((entry) => !optionalText(entry, "replyCommentKey"));
    // 只剩回复、原话已经删掉的，没有可以处理的内容。
    if (!root) return [];
    const first = readEntry(root, self);
    const id: RowCommentId = {
      in: "row",
      tableId: row.tableId,
      recordId: row.recordId,
      topicId,
      key: first.key,
    };
    return [
      {
        id,
        place: { kind: "row" as const, gridId: row.tableId, rowId: row.recordId },
        quote: "",
        resolved: false,
        first,
        replies: ordered.filter((entry) => entry !== root).map((entry) => readEntry(entry, self)),
        complete,
      },
    ];
  });
  return { threads, unread: sources.reduce((sum, source) => sum + pictures(source), 0) };
}

async function readSources(
  scope: EditScope,
  { tableId, recordId }: Row,
): Promise<{ sources: JsonObject[]; complete: boolean }> {
  const sources = new Map<string, JsonObject>();
  const seen = new Set<string>();
  let nextToken: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await scope.read("aitable", "list_comments", {
      baseId: scope.nodeId,
      tableId,
      recordId,
      pageSize: COMMENTS_PER_PAGE,
      ...(nextToken === null ? {} : { nextToken }),
    });
    const body = requireObject(data);
    for (const source of requireList(body, "comments").map(requireObject))
      sources.set(requireId(source, "commentKey"), source);
    if (typeof body.hasMore !== "boolean") throw new ConnectorError("platform-changed");
    if (!body.hasMore) return { sources: [...sources.values()], complete: true };
    nextToken = freshCursor(optionalText(body, "nextToken"), seen);
  }
  return { sources: [...sources.values()], complete: false };
}

function readEntry(source: JsonObject, self: Awaited<ReturnType<EditScope["self"]>>): CommentEntry {
  const userId = optionalText(source, "creatorUserId");
  const corpId = optionalText(source, "creatorCorpId");
  return {
    key: requireId(source, "commentKey"),
    text: typeof source.content === "string" ? source.content : "",
    mine: self && userId && corpId ? userId === self.userId && corpId === self.corpId : null,
    createdAt: timeOf(source),
  };
}

function timeOf({ createTime }: JsonObject): number {
  if (typeof createTime !== "number") throw new ConnectorError("platform-changed");
  return createTime;
}

function pictures({ richContent }: JsonObject): number {
  return Array.isArray(richContent)
    ? richContent.filter((part) => isObject(part) && part.type === "image").length
    : 0;
}
