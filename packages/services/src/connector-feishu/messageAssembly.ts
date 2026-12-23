import type { RemoteConversationKind, RemoteMessage } from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import type { ChatDirectory } from "./chatDirectory.js";
import { createExpiringMap } from "./expiringMap.js";
import { forwardedText } from "./forwardedText.js";
import type { FoundMessage, MessageApi } from "./messageApi.js";
import { readBody, type BodyNames } from "./messageBody.js";
import { isItemFailure } from "./messageErrors.js";
import { messageLabels, type MessageLabels } from "./messageLabels.js";
import type { MessageRecord } from "./messageRecord.js";
import { optionalText } from "./payload.js";
import { isPersonId, type PeopleNames } from "./people.js";

const PARENTS_KEPT_MS = 30 * 60_000;
const MAX_PARENTS = 1_000;
const MAX_QUOTE_CHARS = 500;

export interface LocatedMessage {
  record: MessageRecord;
  conversationId: string;
  kind: RemoteConversationKind;
}

export interface MessageAssembler {
  /** 补上姓名、引用的原文、转发的内容，换成收件箱的格式；顺序不变。 */
  assemble(
    items: readonly LocatedMessage[],
    options: { withReadState: boolean },
    scope: CallScope,
  ): Promise<RemoteMessage[]>;
  /** 搜得到、取不到正文的，写明请到平台里看；顺序不变。 */
  placeholders(items: readonly FoundMessage[], scope: CallScope): Promise<RemoteMessage[]>;
}

export interface MessageAssemblyDeps {
  api: FeishuApi;
  messages: MessageApi;
  people: PeopleNames;
  chats: ChatDirectory;
  now(): number;
}

export function createMessageAssembler(deps: MessageAssemblyDeps): MessageAssembler {
  const { api, messages, people, chats } = deps;
  /** 一个话题里的回复都指向同一条，不必每次再取；null 表示取不到。 */
  const parents = createExpiringMap<string, MessageRecord | null>({
    now: deps.now,
    ttlMs: PARENTS_KEPT_MS,
    limit: MAX_PARENTS,
  });

  const readParents = async (records: readonly MessageRecord[], scope: CallScope) => {
    for (const record of records) parents.set(record.id, record);
    const wanted = records.flatMap(({ parentId }) =>
      parentId && parents.get(parentId) === undefined ? [parentId] : [],
    );
    if (wanted.length === 0) return;
    const fetched = await messages.fetch(wanted, scope);
    for (const id of wanted) {
      const found = fetched.get(id);
      parents.set(id, found?.state === "read" ? found.record : null);
    }
  };

  /** 合并转发本身只有一句固定的话，里面的内容要逐条单独取。 */
  const readForwarded = async (records: readonly MessageRecord[], scope: CallScope) => {
    const contents = new Map<string, readonly MessageRecord[]>();
    for (const { id, type, recalled } of records) {
      if (type !== "merge_forward" || recalled) continue;
      try {
        contents.set(id, await messages.fetchOne(id, scope));
      } catch (error) {
        if (!isItemFailure(error)) throw error;
      }
    }
    return contents;
  };

  const learnNames = async (records: readonly MessageRecord[], scope: CallScope) => {
    for (const { sender, mentions } of records)
      for (const { id, name } of [sender, ...mentions]) if (id && name) people.learn(id, name);
    const unnamed = records.flatMap(({ type, sender, content }) => {
      const card = type === "share_user" ? optionalText(content.user_id) : null;
      return [sender.kind === "user" ? sender.id : null, card].flatMap((id) =>
        id && people.nameOf(id) === null ? [id] : [],
      );
    });
    if (unnamed.length > 0) await people.lookup(unnamed, scope);
    for (const { type, content } of records) {
      const chatId = type === "share_chat" ? optionalText(content.chat_id) : null;
      if (chatId) await chats.titleOf(chatId, scope);
    }
  };

  return {
    async assemble(items, { withReadState }, scope) {
      if (items.length === 0) return [];
      const { brand } = await api.account(scope);
      const labels = messageLabels(brand);
      const self = await people.self(scope);
      const records = items.map(({ record }) => record);
      // 刚加入的群还没有列到，先问清名称：确认框里要写明发到哪个群。问过一次就记住。
      for (const { conversationId, kind } of items)
        if (kind === "group") await chats.titleOf(conversationId, scope);
      await readParents(records, scope);
      const forwarded = await readForwarded(records, scope);
      const parentOf = ({ parentId }: MessageRecord) =>
        (parentId ? parents.get(parentId) : null) ?? null;
      const related = [
        ...records.flatMap((record) => parentOf(record) ?? []),
        ...forwarded.values(),
      ];
      await learnNames([...records, ...related.flat()], scope);
      const theirs = records.filter(({ sender, recalled }) => sender.id !== self && !recalled);
      const read = withReadState
        ? await messages.readStates(
            theirs.map(({ id }) => id),
            scope,
          )
        : null;
      const writer = createWriter(labels, people, chats);
      return items.map((item) => {
        const { record } = item;
        const contents = forwarded.get(record.id) ?? null;
        const remote = writer.toRemote(item, { self, parent: parentOf(record), contents });
        return remote.mine
          ? { ...remote, read: true }
          : { ...remote, read: read?.get(remote.id) ?? null };
      });
    },

    async placeholders(items, scope) {
      if (items.length === 0) return [];
      const { brand } = await api.account(scope);
      const self = await people.self(scope);
      const senders = items.flatMap(({ senderId }) => (senderId ? [senderId] : []));
      await people.lookup(senders.filter(isPersonId), scope);
      return items.map(({ id, conversationId, direct, senderId, sentAt }) => {
        const name = senderId ? people.nameOf(senderId) : null;
        const mine = senderId === self;
        return {
          id,
          conversationId,
          conversationTitle: titleOf(chats, conversationId, direct && !mine ? name : null),
          conversationKind: direct ? "direct" : "group",
          threadId: null,
          sender: { id: senderId ?? "", name, kind: "unknown" },
          mine,
          mentionsMe: false,
          mentionsAll: false,
          sentAt,
          // 比真正的那一条旧，之后取到了正文就能换掉它。
          updatedAt: sentAt - 1,
          kind: "other",
          text: messageLabels(brand).unreadable,
          quote: null,
          attachments: [],
          recalled: false,
          read: null,
        };
      });
    },
  };
}

interface Surroundings {
  self: string;
  parent: MessageRecord | null;
  /** 合并转发里的内容；取不到时为 null。 */
  contents: readonly MessageRecord[] | null;
}

function createWriter(labels: MessageLabels, people: PeopleNames, chats: ChatDirectory) {
  const names: BodyNames = {
    person: (id) => people.nameOf(id),
    chat: (id) => chats.known(id)?.title ?? null,
  };
  const nameOf = ({ sender }: MessageRecord) => sender.name ?? people.nameOf(sender.id);
  const bodyOf = (record: MessageRecord, contents: readonly MessageRecord[] | null) => {
    const body = readBody(record, labels, names);
    if (record.recalled) return { ...body, text: "", attachments: [], mentionsAll: false };
    if (record.type !== "merge_forward") return body;
    const text = contents
      ? forwardedText(record, contents, labels, (child) => ({
          name: nameOf(child),
          text: readBody(child, labels, names).text,
        }))
      : `${labels.forwarded}\n${labels.forwardedUnreadable}`;
    return { ...body, text };
  };
  const quoteOf = (parent: MessageRecord | null): RemoteMessage["quote"] => {
    if (!parent || parent.recalled) return null;
    const { text } = readBody(parent, labels, names);
    return { messageId: parent.id, senderName: nameOf(parent), text: shortened(text) };
  };

  return {
    toRemote(
      { record, conversationId, kind }: LocatedMessage,
      { self, parent, contents }: Surroundings,
    ): Omit<RemoteMessage, "read"> {
      const { id, sender, mentions, sentAt, updatedAt, threadId, recalled } = record;
      const mine = sender.kind === "user" && sender.id === self;
      const name = nameOf(record);
      const named = !mine && mentions.some((item) => item.id === self);
      const answered = !mine && parent?.sender.id === self;
      return {
        id,
        conversationId,
        conversationTitle: titleOf(chats, conversationId, kind === "direct" && !mine ? name : null),
        conversationKind: kind,
        threadId,
        sender: { ...sender, name },
        mine,
        mentionsMe: named || answered,
        mentionedDirectly: named,
        sentAt,
        updatedAt,
        recalled,
        quote: quoteOf(parent),
        ...bodyOf(record, contents),
      };
    },
  };
}

/** 单聊的名称就是对方的姓名。 */
function titleOf(chats: ChatDirectory, id: string, peerName: string | null): string | null {
  return chats.known(id)?.title ?? peerName;
}

/** 引用只是用来看出在说哪一条。先粗略截短，不把很长的正文整个拆开。 */
function shortened(text: string): string {
  if (text.length <= MAX_QUOTE_CHARS) return text;
  return Array.from(text.slice(0, MAX_QUOTE_CHARS * 2))
    .slice(0, MAX_QUOTE_CHARS)
    .join("");
}
