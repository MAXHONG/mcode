import { ConnectorError } from "@mcode/shared";
import type { DocumentComment, EditPage, EditPlace } from "../../connectors/editingData.js";
import { columnLetters, parseArea } from "../csvPage.js";
import {
  freshCursor,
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

/** 文字文档和在线表格里的评论。每条还要另外查回复，所以一页少取一些。 */
const COMMENTS_PER_PAGE = 20;
const REPLIES_PER_PAGE = 50;
/** 一条评论的回复最多查这么多次；还没查完的如实说没有读全。 */
const MAX_REPLY_CALLS = 20;

type DocumentCommentId = Extract<CommentId, { in: "document" }>;

/** 平台只给作者编号。相同一定是本人；不同时说不准，两边的编号可能不是同一种。 */
async function isOwn(scope: EditScope, creatorId: unknown): Promise<true | null> {
  if (typeof creatorId !== "string" || !creatorId) return null;
  return (await scope.self())?.userId === creatorId || null;
}

export async function readDocumentComments(
  scope: EditScope,
  kind: "text" | "sheet",
  cursor: string | null,
): Promise<EditPage<DocumentComment>> {
  const page = await scope.read(
    "doc-comment",
    kind === "text" ? "list_comments" : "list_sheet_comments",
    {
      nodeId: scope.nodeId,
      pageSize: COMMENTS_PER_PAGE,
      ...(cursor === null ? {} : { nextToken: cursor }),
    },
  );
  const listed = requireList(page, "commentList").map(requireObject);
  const ids = listed.map(readId);
  // 列表里没有作者，内容的写法也可能和单独查时不同；统一用单独查到的，之后才比得出有没有变。
  const details = await readDetails(scope, ids);
  const items: DocumentComment[] = [];
  for (const [index, source] of listed.entries()) {
    const id = ids[index]!;
    const detail = details.get(id.key) ?? null;
    const thread = await readThreadOf(
      scope,
      detail ? id : { ...id, topicId: null },
      detail ?? source,
    );
    const quote = optionalText(source, "quote") ?? "";
    items.push(toComment({ ...thread, quote, place: cellOf(source) }));
  }
  if (typeof page.hasMore !== "boolean") throw new ConnectorError("platform-changed");
  const next = page.hasMore
    ? freshCursor(optionalText(page, "nextToken"), new Set(cursor === null ? [] : [cursor]))
    : null;
  return { items, nextCursor: next, unread: 0 };
}

/** 一条评论现在的样子；已经删掉的为 null。 */
export async function readDocumentThread(
  scope: EditScope,
  id: DocumentCommentId,
): Promise<CommentThread | null> {
  const detail = (await readDetails(scope, [id])).get(id.key);
  return detail ? readThreadOf(scope, id, detail) : null;
}

/** 有没有人接着这一条往下回复。 */
export async function hasReplies(
  scope: EditScope,
  topicId: string,
  commentKey: string,
): Promise<boolean> {
  const { replies, complete } = await readReplies(scope, topicId, commentKey, MAX_REPLY_CALLS);
  return replies.length > 0 || !complete;
}

function readId(source: JsonObject): DocumentCommentId {
  // 官方说明：全文评论的话题固定是 global。
  const topicId = optionalText(source, "topicId") ?? (source.isGlobal === true ? "global" : null);
  return { in: "document", topicId, key: requireId(source, "commentKey") };
}

function cellOf(source: JsonObject): EditPlace | null {
  const gridId = optionalText(source, "sheetId");
  const range = optionalText(source, "range");
  if (!gridId || !range) return null;
  const { top, left } = parseArea(range);
  return { kind: "cell", gridId, rowId: String(top), columnId: columnLetters(left) };
}

async function readDetails(
  scope: EditScope,
  ids: readonly DocumentCommentId[],
): Promise<Map<string, JsonObject>> {
  const comments = ids.flatMap(({ topicId, key }) =>
    topicId === null ? [] : [{ topicId, commentKey: key }],
  );
  if (comments.length === 0) return new Map();
  const body = await scope.read("doc-comment", "batch_query_comments", {
    nodeId: scope.nodeId,
    comments,
  });
  return new Map(
    requireList(body, "commentList")
      .map(requireObject)
      .filter(({ found }) => found === true)
      .map((detail) => [requireId(detail, "commentKey"), detail]),
  );
}

async function readThreadOf(
  scope: EditScope,
  id: DocumentCommentId,
  source: JsonObject,
): Promise<CommentThread> {
  const { replies, complete } =
    id.topicId === null
      ? { replies: [], complete: false }
      : await readAllReplies(scope, id.topicId, id.key);
  return {
    id,
    place: null,
    quote: optionalText(source, "quote") ?? "",
    resolved: source.isSolved === true,
    first: await readEntry(scope, id.key, source),
    replies,
    complete,
  };
}

async function readEntry(
  scope: EditScope,
  key: string,
  { content, creatorId, createTime }: JsonObject,
): Promise<CommentEntry> {
  if (typeof createTime !== "number") throw new ConnectorError("platform-changed");
  return {
    key,
    text: typeof content === "string" ? content : "",
    mine: await isOwn(scope, creatorId),
    createdAt: createTime,
  };
}

/** 平台一次只给直接回复。有人回复的是某条回复时也要读到，“不用改了”常常写在那里。 */
async function readAllReplies(
  scope: EditScope,
  topicId: string,
  rootKey: string,
): Promise<{ replies: CommentEntry[]; complete: boolean }> {
  const found = new Map<string, CommentEntry>();
  const pending = [rootKey];
  let calls = MAX_REPLY_CALLS;
  let complete = true;
  for (let key = pending.shift(); key !== undefined; key = pending.shift()) {
    const page = await readReplies(scope, topicId, key, calls);
    calls -= page.calls;
    for (const { entry, emoji } of page.replies) {
      if (found.has(entry.key) || entry.key === rootKey) continue;
      found.set(entry.key, entry);
      if (!emoji) pending.push(entry.key);
    }
    complete &&= page.complete;
    if (calls <= 0 && pending.length > 0) complete = false;
    if (!complete) break;
  }
  const replies = [...found.values()].toSorted((left, right) => left.createdAt - right.createdAt);
  return { replies, complete };
}

async function readReplies(
  scope: EditScope,
  topicId: string,
  commentKey: string,
  maxCalls: number,
): Promise<{
  replies: Array<{ entry: CommentEntry; emoji: boolean }>;
  complete: boolean;
  calls: number;
}> {
  const replies: Array<{ entry: CommentEntry; emoji: boolean }> = [];
  const seen = new Set<string>();
  let pageToken: string | null = null;
  for (let calls = 1; ; calls++) {
    const body = await scope.read("doc-comment", "list_replies", {
      nodeId: scope.nodeId,
      topicId,
      commentKey,
      pageSize: REPLIES_PER_PAGE,
      ...(pageToken === null ? {} : { pageToken }),
    });
    for (const source of requireList(body, "replyList").map(requireObject)) {
      const entry = await readEntry(scope, requireId(source, "commentKey"), source);
      replies.push({ entry, emoji: source.isEmoji === true });
    }
    if (typeof body.complete !== "boolean") throw new ConnectorError("platform-changed");
    if (body.complete) return { replies, complete: true, calls };
    if (calls >= maxCalls) return { replies, complete: false, calls };
    pageToken = freshCursor(optionalText(body, "nextPageToken"), seen);
  }
}
