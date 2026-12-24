import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type { DocumentComment, EditPlace } from "../../connectors/editingData.js";
import { digestOfValue } from "./plan.js";

/** 一条评论和它的全部回复。文档的评论和 AI 表格记录的评论读法不同，读出来是一个样子。 */
export interface CommentThread {
  id: CommentId;
  place: EditPlace | null;
  quote: string;
  resolved: boolean;
  first: CommentEntry;
  replies: CommentEntry[];
  /** 平台没有给够信息，或回复太多没读完时为 false。 */
  complete: boolean;
}

export interface CommentEntry {
  key: string;
  text: string;
  mine: boolean | null;
  createdAt: number;
}

const idSchema = z.discriminatedUnion("in", [
  z.object({
    in: z.literal("document"),
    /** 平台没有给时为 null：读不到回复，也就不能代为处理。 */
    topicId: z.string().nullable(),
    key: z.string(),
  }),
  z.object({
    in: z.literal("row"),
    tableId: z.string(),
    recordId: z.string(),
    topicId: z.string(),
    key: z.string(),
  }),
]);
export type CommentId = z.infer<typeof idSchema>;

export function encodeCommentId(id: CommentId): string {
  return JSON.stringify(id);
}

export function decodeCommentId(commentId: string): CommentId {
  try {
    return idSchema.parse(JSON.parse(commentId));
  } catch {
    throw new ConnectorError("invalid-request");
  }
}

/** 原话、全部回复和是否已解决，有一样变了就不同。 */
export function threadMark({ first, resolved, replies }: CommentThread): string {
  const content = [first.text, resolved, replies.map(({ key, text }) => [key, text])];
  return digestOfValue(content);
}

/** 钉钉只给作者的编号，不给姓名。 */
export function toComment(thread: CommentThread): DocumentComment {
  const { id, first, complete } = thread;
  const reachable = id.topicId !== null;
  return {
    id: encodeCommentId(id),
    place: thread.place,
    quote: thread.quote,
    author: null,
    mine: first.mine,
    text: first.text,
    createdAt: first.createdAt,
    resolved: thread.resolved,
    replies: thread.replies.map(({ text, mine, createdAt }) => ({
      author: null,
      mine,
      text,
      createdAt,
    })),
    repliesComplete: complete,
    canReply: reachable,
    // AI 表格记录的评论没有“已解决”。
    canResolve: reachable && id.in === "document",
    mark: threadMark(thread),
  };
}
