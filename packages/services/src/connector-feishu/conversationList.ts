import type { RemoteConversation, RemoteUnreadableReason } from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { readChat, type ChatDirectory, type ListedChat } from "./chatDirectory.js";
import { chatLink } from "./endpoints.js";
import { inGroups, type MessageApi } from "./messageApi.js";
import { isItemFailure, unreadableReason } from "./messageErrors.js";
import { eachPage, fieldsOf, flagOf, listOf, pageOf, textOf } from "./payload.js";
import { isPersonId, type PeopleNames } from "./people.js";
import { MUTE_SCOPE } from "./scopes.js";
import type { UndocumentedRoutes } from "./undocumentedRoutes.js";

const PAGE_SIZE = 100;
/** 试一个群能不能读要一次请求，都算在每月次数里；先试最近活跃的，其余的下次再试。 */
const PROBES_PER_LISTING = 100;
const PROBES_AT_ONCE = 4;
/** 平台不列单聊时，从最近这些天的消息里找。 */
const DIRECT_LOOKBACK_MS = 30 * 24 * 60 * 60_000;
const DIRECT_SEARCH_PAGES = 10;

export interface ConversationListDeps {
  api: FeishuApi;
  messages: MessageApi;
  people: PeopleNames;
  chats: ChatDirectory;
  undocumented: UndocumentedRoutes;
  now(): number;
}

/** 从最近活跃的开始列。读不到内容的群也列出来，注明原因。 */
export async function* listConversations(
  deps: ConversationListDeps,
  scope: CallScope,
): AsyncGenerator<RemoteConversation[], void, undefined> {
  const { brand } = await deps.api.account(scope);
  const probes = { left: PROBES_PER_LISTING };
  let directSeen = false;
  const describe = async (page: readonly ListedChat[]) => {
    const listed = await withNames(deps, page, scope);
    const muted = await mutedAmong(deps, listed, scope);
    const unreadable = await unreadableAmong(deps, listed, probes, scope);
    return listed.map(({ id, kind, title }) => {
      deps.chats.remember(id, { kind, title });
      return {
        id,
        kind,
        title: title ?? "",
        muted: muted.has(id),
        url: chatLink(brand, id),
        unreadable: unreadable.get(id) ?? null,
      };
    });
  };
  for await (const items of chatPages(deps, scope)) {
    const page = items.map(readChat).filter((chat) => !chat.dissolved);
    directSeen ||= page.some((chat) => chat.kind === "direct");
    if (page.length > 0) yield await describe(page);
  }
  if (directSeen) return;
  const direct = await directFromSearch(deps, scope);
  for (const page of inGroups(direct, PAGE_SIZE)) yield await describe(page);
}

/** 带上没有公开的参数才会列出单聊；平台不认这个参数时只列群。 */
async function* chatPages(
  { api, undocumented }: ConversationListDeps,
  scope: CallScope,
): AsyncGenerator<unknown[], void, undefined> {
  const read = async (types: string | null, pageToken: string | null) =>
    pageOf(
      await api.data(
        {
          route: "chat-list",
          path: "/im/v1/chats",
          query: {
            user_id_type: "open_id",
            sort_type: "ByActiveTimeDesc",
            page_size: PAGE_SIZE,
            page_token: pageToken,
            types,
          },
        },
        scope,
      ),
      "items",
    );
  const first = await undocumented.attempt("chat-list", () => read("p2p,group", null));
  const types = first ? "p2p,group" : null;
  yield* eachPage(async (token) => (token === null && first ? first : read(types, token)));
}

/** 单聊没有自己的名称，用对方的姓名。 */
async function withNames(
  { people }: ConversationListDeps,
  chats: readonly ListedChat[],
  scope: CallScope,
): Promise<ListedChat[]> {
  const peers = chats.flatMap(({ title, peerId }) => (title === null && peerId ? [peerId] : []));
  if (peers.length === 0) return [...chats];
  const names = await people.lookup(peers, scope);
  return chats.map((chat) => ({
    ...chat,
    title: chat.title ?? (chat.peerId && names.get(chat.peerId)) ?? null,
  }));
}

async function mutedAmong(
  { api, undocumented }: ConversationListDeps,
  chats: readonly ListedChat[],
  scope: CallScope,
): Promise<ReadonlySet<string>> {
  const { scopes } = await api.account(scope);
  if (!scopes.includes(MUTE_SCOPE)) return new Set();
  const muted = await undocumented.attempt("chat-mute", async () => {
    const data = await api.data(
      {
        route: "chat-mute",
        method: "POST",
        path: "/im/v1/chat_user_setting/batch_get_mute_status",
        body: { chat_ids: chats.map(({ id }) => id) },
      },
      scope,
    );
    return listOf(data.items ?? [])
      .map(fieldsOf)
      .filter((item) => flagOf(item.is_muted))
      .map((item) => textOf(item.chat_id));
  });
  return new Set(muted);
}

/** 搜索不会提到读不到的群，不试一下就只能显示成“没有消息”。 */
async function unreadableAmong(
  { messages, chats: directory }: ConversationListDeps,
  chats: readonly ListedChat[],
  probes: { left: number },
  scope: CallScope,
): Promise<ReadonlyMap<string, RemoteUnreadableReason>> {
  const untested = chats
    .filter(({ id, kind }) => kind === "group" && directory.verdict(id) === undefined)
    .slice(0, probes.left);
  probes.left -= untested.length;
  for (const group of inGroups(untested, PROBES_AT_ONCE))
    await Promise.all(
      group.map(async ({ id }) => {
        const verdict = await probe(messages, id, scope);
        if (verdict !== undefined) directory.judge(id, verdict);
      }),
    );
  return new Map(
    chats.flatMap(({ id }) => {
      const reason = directory.verdict(id);
      return reason ? [[id, reason] as const] : [];
    }),
  );
}

/** undefined 表示这次没有试出来。 */
async function probe(
  messages: MessageApi,
  chatId: string,
  scope: CallScope,
): Promise<RemoteUnreadableReason | null | undefined> {
  try {
    const container = { type: "chat", id: chatId } as const;
    await messages.list(container, { limit: 1, newestFirst: true }, scope).next();
    return null;
  } catch (error) {
    const reason = unreadableReason(error);
    if (reason) return reason;
    if (!isItemFailure(error)) throw error;
    return undefined;
  }
}

async function directFromSearch(
  { messages, people, now }: ConversationListDeps,
  scope: CallScope,
): Promise<ListedChat[]> {
  const self = await people.self(scope);
  const found = new Map<string, ListedChat>();
  const range = { from: now() - DIRECT_LOOKBACK_MS, to: now() };
  let pages = 0;
  for await (const page of messages.search(range, "p2p", scope)) {
    for (const { conversationId: id, senderId } of page.found) {
      if (found.get(id)?.peerId) continue;
      const peerId =
        senderId !== null && senderId !== self && isPersonId(senderId) ? senderId : null;
      found.set(id, { id, kind: "direct", title: null, peerId, dissolved: false });
    }
    if (++pages === DIRECT_SEARCH_PAGES) break;
  }
  return [...found.values()];
}
