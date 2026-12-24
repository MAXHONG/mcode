import { ConnectorError } from "@mcode/shared";
import type { DocumentComment, EditPage } from "#src/connectors/editingData.js";
import { labelsOf } from "../labels.js";
import {
  fieldsOf,
  flagOf,
  listOf,
  optionalText,
  pageOf,
  platformChanged,
  secondsOf,
  textOf,
  type Fields,
} from "../payload.js";
import { tokenOf } from "../remoteIds.js";
import { commentIdsOf } from "./docxElements.js";
import { readDocx } from "./docxDocument.js";
import { digestOf, type EditTarget } from "./operation.js";

const COMMENTS_PER_PAGE = 50;
const REPLIES_PER_PAGE = 100;
/** 一条评论的回复最多翻这么多页，再多就说明没有读全。 */
const REPLY_PAGES = 10;

interface Reply {
  id: string;
  user: string;
  elements: Fields[];
  /** 用来比较的写法；@ 到的人写编号，姓名会变，也不一定查得到。 */
  text: string;
  createdAt: number;
}

export interface CommentThread {
  id: string;
  /** 对着整篇说的，没有划词。 */
  whole: boolean;
  quote: string;
  resolved: boolean;
  /** 第一条是评论的正文。 */
  replies: Reply[];
  complete: boolean;
}

const commentsPath = ({ document }: EditTarget) => `/drive/v1/files/${document}/comments`;
export const commentQuery = ({ type }: EditTarget) => ({
  file_type: type,
  user_id_type: "open_id",
});

/** 没有解决的和已经解决的要分两遍查：平台不写明时只给没有解决的。游标开头是在查哪一遍。 */
export async function readComments(
  target: EditTarget,
  cursor: string | null,
): Promise<EditPage<DocumentComment>> {
  const [, phase = "open", token = ""] = /^(open|solved):(.*)$/u.exec(cursor ?? "open:") ?? [];
  if (cursor !== null && !token && phase === "open") throw new ConnectorError("invalid-request");
  const data = await target.api.data(
    {
      route: "comment-list",
      path: commentsPath(target),
      query: {
        ...commentQuery(target),
        is_solved: String(phase === "solved"),
        page_size: COMMENTS_PER_PAGE,
        page_token: token || null,
      },
    },
    target.scope,
  );
  const { items, next } = pageOf(data, "items");
  if (next !== null && next === token) throw platformChanged();
  const threads: CommentThread[] = [];
  for (const item of items) threads.push(await readThread(target, fieldsOf(item)));
  const following = phase === "open" ? "solved:" : null;
  const nextCursor = next === null ? following : `${phase}:${next}`;
  return { items: await toComments(target, threads), nextCursor, unread: 0 };
}

/** 一条评论现在的样子；已经不在了为 null。 */
export async function readCommentThread(
  target: EditTarget,
  id: string,
): Promise<CommentThread | null> {
  const data = await target.api.data(
    {
      route: "comment-batch",
      method: "POST",
      path: `${commentsPath(target)}/batch_query`,
      query: commentQuery(target),
      body: { comment_ids: [tokenOf(id)] },
    },
    target.scope,
  );
  const found = listOf(data.items ?? [])
    .map(fieldsOf)
    .find((item) => item.comment_id === id);
  return found ? readThread(target, found) : null;
}

async function readThread(target: EditTarget, comment: Fields): Promise<CommentThread> {
  const id = tokenOf(comment.comment_id);
  const listed = listOf(fieldsOf(comment.reply_list ?? {}).replies ?? []);
  const { items, complete } = flagOf(comment.has_more ?? false)
    ? await readReplies(target, id)
    : { items: listed, complete: true };
  const replies = items.map(fieldsOf).map((reply): Reply => {
    const elements = listOf(fieldsOf(reply.content ?? {}).elements ?? []).map(fieldsOf);
    return {
      id: tokenOf(reply.reply_id),
      user: textOf(reply.user_id),
      elements,
      text: wordsOf(elements, (user) => `@${user}`),
      createdAt: secondsOf(reply.create_time) * 1000,
    };
  });
  return {
    id,
    whole: flagOf(comment.is_whole ?? false),
    quote: optionalText(comment.quote) ?? "",
    resolved: flagOf(comment.is_solved ?? false),
    replies,
    complete,
  };
}

/** 评论里只带了前几条回复时，从头翻一遍。 */
async function readReplies(target: EditTarget, comment: string) {
  const items: unknown[] = [];
  let token: string | null = null;
  for (let pages = 0; pages < REPLY_PAGES; pages++) {
    const data: Fields = await target.api.data(
      {
        route: "comment-replies",
        path: `${commentsPath(target)}/${comment}/replies`,
        query: { ...commentQuery(target), page_size: REPLIES_PER_PAGE, page_token: token },
      },
      target.scope,
    );
    const page = pageOf(data, "items");
    items.push(...page.items);
    if (page.next === null) return { items, complete: true };
    if (page.next === token) throw platformChanged();
    token = page.next;
  }
  return { items, complete: false };
}

/** 发出去时要转义尖括号；读回来有没有换回去，官方没有说明，两种都认。 */
export const escaped = (text: string) => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unescaped = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">");

function wordsOf(elements: readonly Fields[], nameOf: (user: string) => string): string {
  return elements
    .map((element) => {
      switch (element.type) {
        case "text_run":
          return unescaped(optionalText(fieldsOf(element.text_run).text) ?? "");
        case "docs_link":
          return textOf(fieldsOf(element.docs_link).url);
        case "person":
          return nameOf(textOf(fieldsOf(element.person).user_id));
        default:
          return "";
      }
    })
    .join("");
}

export function threadMark({ quote, resolved, replies }: CommentThread): string {
  return digestOf([quote, resolved, replies.map(({ id, text }) => [id, text])]);
}

async function toComments(
  target: EditTarget,
  threads: readonly CommentThread[],
): Promise<DocumentComment[]> {
  if (threads.length === 0) return [];
  const { people, scope, api } = target;
  const mentioned = (elements: readonly Fields[]) =>
    elements.flatMap(({ type, person }) =>
      type === "person" ? [textOf(fieldsOf(person).user_id)] : [],
    );
  const replies = threads.flatMap((thread) => thread.replies);
  const names = await people.lookup(
    replies.flatMap(({ user, elements }) => [user, ...mentioned(elements)]),
    scope,
  );
  const { scopes, brand } = await api.account(scope);
  const { person, unknownPerson } = labelsOf(brand);
  const self = await people.self(scope);
  const blocks = await blocksOf(target, threads);
  const nameOf = (user: string) => {
    const name = names.get(user);
    return name ? person(name) : unknownPerson;
  };
  const entryOf = ({ user, elements, createdAt }: Reply) => ({
    author: names.get(user) ?? null,
    mine: user === self,
    text: wordsOf(elements, nameOf),
    createdAt,
  });
  const can = (scopeName: string) => scopes.includes(scopeName);
  return threads.map((thread) => {
    const [first, ...others] = thread.replies;
    const blockId = blocks.get(thread.id);
    return {
      id: thread.id,
      place: blockId ? { kind: "block", blockId } : null,
      quote: thread.quote,
      ...(first ? entryOf(first) : { author: null, mine: null, text: "", createdAt: 0 }),
      resolved: thread.resolved,
      replies: others.map(entryOf),
      repliesComplete: thread.complete,
      // 官方说明：全文评论和已经解决的评论回复不了。
      canReply: !thread.whole && !thread.resolved && can("docs:document.comment:create"),
      canResolve: can("docs:document.comment:update"),
      mark: threadMark(thread),
    };
  });
}

/** 新版文档的正文里记着每条划词评论在哪一段；几段都有时取第一段。 */
async function blocksOf(
  target: EditTarget,
  threads: readonly CommentThread[],
): Promise<ReadonlyMap<string, string>> {
  const blocks = new Map<string, string>();
  if (target.type !== "docx" || threads.every(({ whole }) => whole)) return blocks;
  for (const [blockId, { elements }] of (await readDocx(target)).texts)
    for (const id of elements.flatMap(commentIdsOf)) if (!blocks.has(id)) blocks.set(id, blockId);
  return blocks;
}
