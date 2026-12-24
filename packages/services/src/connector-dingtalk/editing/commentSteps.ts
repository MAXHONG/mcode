import { ConnectorError, type EditSpot } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  PreparedChange,
} from "../../connectors/editingData.js";
import { isObject, optionalText } from "../shape.js";
import {
  type CommentId,
  type CommentThread,
  decodeCommentId,
  encodeCommentId,
  threadMark,
} from "./commentThread.js";
import { hasReplies, readDocumentThread } from "./documentComments.js";
import { notUndoable, prepared, skip, skipPlace } from "./plan.js";
import { readRowThread } from "./rowComments.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";

/** 回复评论、标成已解决。平台给的编号可以当场再查一次，所以不用记着内容。 */
export const COMMENT_REPLY = "comment.reply";
export const COMMENT_UNREPLY = "comment.unreply";
export const COMMENT_RESOLVE = "comment.resolve";

const replySchema = z.object({
  commentId: z.string(),
  seen: z.string(),
  text: z.string(),
  /** 回复之前已经有的几条，用来认出哪一条是新的。 */
  known: z.array(z.string()),
});
const unreplySchema = z.object({ commentId: z.string(), replyKey: z.string(), text: z.string() });
const resolveSchema = z.object({
  commentId: z.string(),
  seen: z.string(),
  resolved: z.boolean(),
});

const readThread = (scope: EditScope, id: CommentId): Promise<CommentThread | null> =>
  id.in === "document" ? readDocumentThread(scope, id) : readRowThread(scope, id);

const grantOf = (id: CommentId) => (id.in === "document" ? "comments" : "edit");

type Reply = Extract<EditChange, { action: "reply" }>;
type Resolve = Extract<EditChange, { action: "resolve" }>;

export async function prepareReply(
  scope: EditScope,
  { commentId, seen, text: raw }: Reply,
): Promise<PreparedChange> {
  const text = raw.trim();
  const checked = await target(scope, commentId, seen);
  if ("steps" in checked) return checked;
  const { thread, spot } = checked;
  if (!text) return prepared([], [skip(0, spot, "invalid-value")]);
  return prepared([
    step(COMMENT_REPLY, thread.id, spot, {
      request: { commentId, seen, text, known: thread.replies.map(({ key }) => key) },
      resend: "never",
      before: null,
      after: text,
      undoable: true,
    }),
  ]);
}

export async function prepareResolve(
  scope: EditScope,
  { commentId, seen, resolved }: Resolve,
): Promise<PreparedChange> {
  const checked = await target(scope, commentId, seen);
  if ("steps" in checked) return checked;
  const { thread, spot } = checked;
  if (thread.id.in !== "document") return prepared([], [skip(0, spot, "read-only")]);
  if (thread.resolved === resolved) return prepared([], [skip(0, spot, "unchanged")]);
  return prepared([resolveStep(thread, spot, resolved, true)]);
}

/** 重新读一遍这条评论；做不了时直接给出跳过的原因。 */
async function target(
  scope: EditScope,
  commentId: string,
  seen: string,
): Promise<PreparedChange | { thread: CommentThread; spot: EditSpot }> {
  const id = decodeCommentId(commentId);
  const nowhere: EditSpot = { kind: "comment", quote: "" };
  if (id.topicId === null) return prepared([], [skip(0, nowhere, "read-only")]);
  const thread = await readThread(scope, id);
  if (!thread) return prepared([], [skip(0, nowhere, "gone")]);
  const spot: EditSpot = { kind: "comment", quote: thread.quote };
  // 回复没有读全时，可能有人已经说了“不用改”。
  if (!thread.complete) return prepared([], [skip(0, spot, "read-only")]);
  if (threadMark(thread) !== seen) return prepared([], [skip(0, spot, "changed-by-others")]);
  return { thread, spot };
}

function step(
  kind: string,
  id: CommentId,
  spot: EditSpot,
  {
    request,
    resend,
    ...place
  }: {
    request: object;
    resend: EditStep["resend"];
    before: string | null;
    after: string | null;
    undoable: boolean;
  },
): EditStep {
  return {
    request: encodeRequest(kind, request),
    grant: grantOf(id),
    resend,
    places: [
      {
        item: 0,
        columnId: null,
        spot,
        place: { kind: "comment", commentId: encodeCommentId(id) },
        restore: null,
        ...place,
      },
    ],
  };
}

function resolveStep(
  thread: CommentThread,
  spot: EditSpot,
  resolved: boolean,
  undoable: boolean,
): EditStep {
  const commentId = encodeCommentId(thread.id);
  return step(COMMENT_RESOLVE, thread.id, spot, {
    request: { commentId, seen: threadMark(thread), resolved },
    resend: "same-result",
    before: null,
    after: null,
    undoable,
  });
}

const written = (thread: CommentThread, shown: string): EditPlaceNow => ({
  state: "as-written",
  shown,
  place: { kind: "comment", commentId: encodeCommentId(thread.id) },
  // 给的是整条评论的：接着要标成已解决时，用它来比有没有别人又说了话。
  mark: threadMark(thread),
});

const everyPlace = (places: readonly unknown[], now: EditPlaceNow) => places.map(() => now);

export const commentReply = defineStep(replySchema, {
  async apply(scope, { commentId, seen, text }, send) {
    const id = decodeCommentId(commentId);
    const thread = await readThread(scope, id);
    if (!thread?.complete || threadMark(thread) !== seen) throw new ConnectorError("conflict");
    if (id.in === "document") {
      const outcome = await send("doc-comment", "reply_comment", {
        nodeId: scope.nodeId,
        replyCommentKey: id.key,
        content: text,
      });
      return toApplied(outcome, (body) => optionalText(body, "commentKey"));
    }
    const { tableId, recordId, topicId, key } = id;
    const outcome = await send("aitable", "reply_comment", {
      baseId: scope.nodeId,
      tableId,
      recordId,
      topicId,
      replyCommentKey: key,
      richContent: [{ type: "text", text }],
    });
    return toApplied(outcome, ({ data }) =>
      isObject(data) ? optionalText(data, "commentKey") : null,
    );
  },

  async check(scope, { commentId, text, known }, { places, receipt }) {
    const thread = await readThread(scope, decodeCommentId(commentId));
    if (!thread) return { places: everyPlace(places, { state: "gone" }), receipt };
    const added = thread.replies.filter(
      ({ key, mine, text: now }) => !known.includes(key) && mine !== false && sameText(now, text),
    );
    const found = receipt === null ? added[0] : thread.replies.find(({ key }) => key === receipt);
    if (!found) return { places: everyPlace(places, { state: "as-before" }), receipt };
    if (receipt === null && added.length > 1)
      return { places: everyPlace(places, { state: "unclear" }), receipt };
    return { places: everyPlace(places, written(thread, found.text)), receipt: found.key };
  },

  /** 撤掉自己刚发的那一条。对方收到的通知收不回来。 */
  async undo(scope, { commentId, text }, { places, receipt }) {
    const id = decodeCommentId(commentId);
    const [place] = places;
    if (!place) return prepared([]);
    if (receipt === null) return prepared([], [skipPlace(0, place, "not-undoable")]);
    const thread = await readThread(scope, id);
    const reply = thread?.replies.find(({ key }) => key === receipt);
    if (!reply) return prepared([], [skipPlace(0, place, "unchanged")]);
    if (!sameText(reply.text, text) || (await isAnswered(scope, id, thread!, receipt)))
      return prepared([], [skipPlace(0, place, "changed-by-others")]);
    return prepared([
      step(COMMENT_UNREPLY, id, place.spot, {
        request: { commentId, replyKey: receipt, text },
        resend: "never",
        before: reply.text,
        after: null,
        undoable: false,
      }),
    ]);
  },
});

/** 别人已经接着这条回复说话了，删掉会让他的话没头没尾。AI 表格看不出回的是哪一条，后面有就算。 */
async function isAnswered(
  scope: EditScope,
  id: CommentId,
  { replies }: CommentThread,
  replyKey: string,
): Promise<boolean> {
  if (id.in === "document") return id.topicId !== null && hasReplies(scope, id.topicId, replyKey);
  return replies.at(-1)?.key !== replyKey;
}

/** 平台可能去掉首尾空白，或换掉换行的写法。 */
const sameText = (left: string, right: string) =>
  left.replace(/\s+/gu, " ").trim() === right.replace(/\s+/gu, " ").trim();

export const commentUnreply = defineStep(unreplySchema, {
  async apply(scope, { commentId, replyKey, text }, send) {
    const id = decodeCommentId(commentId);
    const thread = await readThread(scope, id);
    const reply = thread?.replies.find(({ key }) => key === replyKey);
    if (!reply || !sameText(reply.text, text)) throw new ConnectorError("conflict");
    if (id.in === "document") {
      return toApplied(
        await send("doc-comment", "delete_comment", { nodeId: scope.nodeId, commentKey: replyKey }),
      );
    }
    const { tableId, recordId, topicId } = id;
    return toApplied(
      await send("aitable", "delete_comment", {
        baseId: scope.nodeId,
        tableId,
        recordId,
        topicId,
        commentKey: replyKey,
      }),
    );
  },

  async check(scope, { commentId, replyKey }, { places }) {
    const thread = await readThread(scope, decodeCommentId(commentId));
    if (!thread) return { places: everyPlace(places, { state: "gone" }), receipt: null };
    const kept = thread.replies.some(({ key }) => key === replyKey);
    return {
      places: everyPlace(places, kept ? { state: "as-before" } : written(thread, "")),
      receipt: null,
    };
  },

  undo: async (_scope, _request, { places }) => notUndoable(places),
});

export const commentResolve = defineStep(resolveSchema, {
  async apply(scope, { commentId, seen, resolved }, send) {
    const id = decodeCommentId(commentId);
    const thread = await readThread(scope, id);
    if (!thread || threadMark(thread) !== seen) throw new ConnectorError("conflict");
    return toApplied(
      await send("doc-comment", resolved ? "resolve_comment" : "restore_comment", {
        nodeId: scope.nodeId,
        commentKey: id.key,
      }),
    );
  },

  async check(scope, { commentId, resolved }, { places }) {
    const thread = await readThread(scope, decodeCommentId(commentId));
    if (!thread) return { places: everyPlace(places, { state: "gone" }), receipt: null };
    const now =
      thread.resolved === resolved ? written(thread, "") : ({ state: "as-before" } as const);
    return { places: everyPlace(places, now), receipt: null };
  },

  /** 只看是不是还停在我们标的样子；之后有人又说了话，不影响把标记改回去。 */
  async undo(scope, { commentId, resolved }, { places }) {
    const [place] = places;
    if (!place) return prepared([]);
    const thread = await readThread(scope, decodeCommentId(commentId));
    if (!thread) return prepared([], [skipPlace(0, place, "gone")]);
    if (thread.resolved !== resolved) return prepared([], [skipPlace(0, place, "unchanged")]);
    return prepared([resolveStep(thread, place.spot, !resolved, false)]);
  },
});
