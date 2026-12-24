import { ConnectorError, type EditSkipReason, type EditSpot } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  PreparedChange,
} from "#src/connectors/editingData.js";
import { labelsOf } from "../labels.js";
import { tokenOf } from "../remoteIds.js";
import {
  commentQuery,
  escaped,
  readCommentThread,
  threadMark,
  type CommentThread,
} from "./commentThreads.js";
import {
  prepared,
  skipAll,
  skipPlace,
  stepOf,
  type EditOperation,
  type EditTarget,
} from "./operation.js";

type Reply = Extract<EditChange, { action: "reply" }>;
type Resolve = Extract<EditChange, { action: "resolve" }>;

interface ReplyRequest {
  comment: string;
  mark: string;
  text: string;
  /** 回复之前已经有的，没有回执时用来认出哪一条是新的。 */
  known: string[];
}

interface ResolveRequest {
  comment: string;
  mark: string;
  resolved: boolean;
}

interface RemoveRequest {
  comment: string;
  reply: string;
  text: string;
}

/** 一条回复里全部文字的上限。 */
const MAX_REPLY = 10_000;

export async function prepareReply(
  target: EditTarget,
  { commentId, seen, text: raw }: Reply,
): Promise<PreparedChange> {
  const thread = await readCommentThread(target, commentId);
  const text = raw.trim();
  const isValid = text !== "" && [...text].length <= MAX_REPLY;
  const reason = blocked(thread, seen) ?? (isValid ? null : "invalid-value");
  if (reason || !thread) return skipOne(thread, reason ?? "gone");
  if (thread.whole || thread.resolved) return skipOne(thread, "read-only");
  const request: ReplyRequest = {
    comment: thread.id,
    mark: seen,
    text,
    known: thread.replies.map(({ id }) => id),
  };
  return prepared([stepOf("comment-reply", request, [placeOf(thread, null, text, true)])]);
}

export async function prepareResolve(
  target: EditTarget,
  { commentId, seen, resolved }: Resolve,
): Promise<PreparedChange> {
  const thread = await readCommentThread(target, commentId);
  const reason = blocked(thread, seen);
  if (reason || !thread) return skipOne(thread, reason ?? "gone");
  if (thread.resolved === resolved) return skipOne(thread, "unchanged");
  return prepared([await resolving(target, thread, resolved, true)]);
}

/** 回复没有读全时，可能有人已经说了“不用改”，不处理。 */
function blocked(thread: CommentThread | null, seen: string): EditSkipReason | null {
  if (!thread) return "gone";
  if (!thread.complete) return "read-only";
  return threadMark(thread) === seen ? null : "changed-by-others";
}

const spotOf = (thread: CommentThread | null): EditSpot => ({
  kind: "comment",
  quote: thread?.quote ?? "",
});

const skipOne = (thread: CommentThread | null, reason: EditSkipReason) =>
  prepared([], [skipPlace(0, { spot: spotOf(thread), columnId: null }, reason)]);

const placeOf = (
  thread: CommentThread,
  before: string | null,
  after: string | null,
  undoable: boolean,
): EditStepPlace => ({
  item: 0,
  columnId: null,
  spot: spotOf(thread),
  place: { kind: "comment", commentId: thread.id },
  before,
  after,
  restore: null,
  undoable,
});

async function resolving(
  { api, scope }: EditTarget,
  thread: CommentThread,
  resolved: boolean,
  undoable: boolean,
): Promise<EditStep> {
  const labels = labelsOf((await api.account(scope)).brand);
  const [before, after] = resolved
    ? [labels.unresolved, labels.resolved]
    : [labels.resolved, labels.unresolved];
  const request: ResolveRequest = { comment: thread.id, mark: threadMark(thread), resolved };
  return stepOf("comment-resolve", request, [placeOf(thread, before, after, undoable)]);
}

/** 发出之前再看一眼：这期间有人回复过、标过，就不发。 */
async function unchangedThread(target: EditTarget, comment: string, mark: string) {
  const thread = await readCommentThread(target, comment);
  if (!thread || threadMark(thread) !== mark) throw new ConnectorError("conflict");
}

const one = (place: EditPlaceNow, receipt: string | null) => ({ places: [place], receipt });

export const replyStep: EditOperation<ReplyRequest> = {
  async ready(target, { comment, mark, text }) {
    await unchangedThread(target, comment, mark);
    const elements = [{ type: "text_run", text_run: { text: escaped(text) } }];
    return { ids: { comment }, query: commentQuery(target), body: { content: { elements } } };
  },
  receiptOf: (data) => tokenOf(data.reply_id),
  async check(target, request, { receipt }) {
    const thread = await readCommentThread(target, request.comment);
    if (!thread) return one({ state: "gone" }, receipt);
    const found = await findReply(target, thread, request, receipt);
    if (typeof found === "string") return one({ state: found }, receipt);
    const { id, text } = found;
    const now: EditPlaceNow =
      text === request.text
        ? { state: "as-written", shown: text, place: null, mark: threadMark(thread) }
        : { state: "different", shown: text };
    return one(now, id);
  },
  async undo(target, request, step) {
    const thread = await readCommentThread(target, request.comment);
    if (!thread) return skipAll(step, "gone");
    const found = await findReply(target, thread, request, step.receipt);
    if (typeof found === "string") return skipAll(step, "gone");
    if (found.text !== request.text) return skipAll(step, "changed-by-others");
    const removal: RemoveRequest = { comment: thread.id, reply: found.id, text: found.text };
    return prepared([stepOf("reply-remove", removal, [placeOf(thread, found.text, null, false)])]);
  },
};

/** 没有回执时，找本人新回复的、内容一样的那一条。 */
async function findReply(
  { people, scope }: EditTarget,
  { replies, complete }: CommentThread,
  { text, known }: ReplyRequest,
  receipt: string | null,
) {
  if (receipt !== null) return replies.find(({ id }) => id === receipt) ?? "gone";
  const self = await people.self(scope);
  const mine = replies.filter(
    (reply) => reply.user === self && reply.text === text && !known.includes(reply.id),
  );
  const [first, another] = mine;
  if (another || (!first && !complete)) return "unclear";
  return first ?? "as-before";
}

export const resolveStep: EditOperation<ResolveRequest> = {
  async ready(target, { comment, mark, resolved }) {
    await unchangedThread(target, comment, mark);
    return { ids: { comment }, query: commentQuery(target), body: { is_solved: resolved } };
  },
  async check(target, { comment, resolved }, step) {
    const thread = await readCommentThread(target, comment);
    if (!thread) return one({ state: "gone" }, step.receipt);
    if (thread.resolved !== resolved) return one({ state: "as-before" }, step.receipt);
    const shown = step.places[0]!.after ?? "";
    const mark = threadMark(thread);
    return one({ state: "as-written", shown, place: null, mark }, step.receipt);
  },
  async undo(target, { comment, resolved }, step) {
    const thread = await readCommentThread(target, comment);
    if (!thread) return skipAll(step, "gone");
    if (thread.resolved !== resolved) return skipAll(step, "unchanged");
    return prepared([await resolving(target, thread, !resolved, false)]);
  },
};

export const replyRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { comment, reply, text }) {
    const thread = await readCommentThread(target, comment);
    const found = thread?.replies.find(({ id }) => id === reply);
    if (found?.text !== text) throw new ConnectorError("conflict");
    return { ids: { comment, reply }, query: commentQuery(target) };
  },
  async check(target, { comment, reply, text }, step) {
    const thread = await readCommentThread(target, comment);
    const found = thread?.replies.find(({ id }) => id === reply);
    if (!found) {
      const gone = { state: "as-written", shown: "", place: null, mark: null } as const;
      return one(gone, step.receipt);
    }
    const now: EditPlaceNow =
      found.text === text ? { state: "as-before" } : { state: "different", shown: found.text };
    return one(now, step.receipt);
  },
  undo: async (_target, _request, step) => skipAll(step, "not-undoable"),
};
