import type { RemoteConversationKind, RemoteUnreadableReason } from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { createExpiringMap } from "./expiringMap.js";
import { isItemFailure } from "./messageErrors.js";
import { fieldsOf, optionalText, textOf, type Fields } from "./payload.js";

/** 群的设置会变：读不到的过半天再试一次，能读的也一样。 */
const VERDICT_KEPT_MS = 12 * 60 * 60_000;
const MAX_CHATS = 5_000;

export interface ChatFacts {
  kind: RemoteConversationKind;
  /** 平台没有给名称时为 null；单聊的名称是对方的姓名。 */
  title: string | null;
}

/** 见过的会话。只在内存里，用来给消息补上会话名和类型；没有见过的才问平台，每个只问一次。 */
export interface ChatDirectory {
  known(id: string): ChatFacts | null;
  /** 没有名称时保留以前知道的。 */
  remember(id: string, facts: ChatFacts): void;
  /** 见过的直接给出，没见过的问一次平台。 */
  describe(id: string, scope: CallScope): Promise<ChatFacts>;
  /** 平台没有给名称，或本人不在群里问不到时为 null。 */
  titleOf(id: string, scope: CallScope): Promise<string | null>;
  /** 半天内试过能不能读：null 能读，undefined 没有试过。 */
  verdict(id: string): RemoteUnreadableReason | null | undefined;
  judge(id: string, reason: RemoteUnreadableReason | null): void;
}

export function createChatDirectory(api: FeishuApi, now: () => number): ChatDirectory {
  const chats = createExpiringMap<string, ChatFacts>({
    now,
    ttlMs: Number.POSITIVE_INFINITY,
    limit: MAX_CHATS,
  });
  const verdicts = createExpiringMap<string, RemoteUnreadableReason | null>({
    now,
    ttlMs: VERDICT_KEPT_MS,
    limit: MAX_CHATS,
  });

  const remember = (id: string, { kind, title }: ChatFacts) =>
    chats.set(id, { kind, title: title ?? chats.get(id)?.title ?? null });

  const describe = async (id: string, scope: CallScope) => {
    const known = chats.get(id);
    if (known) return known;
    const path = `/im/v1/chats/${encodeURIComponent(id)}`;
    const chat = await api.data({ route: "chat-info", path }, scope);
    const facts = { kind: kindOf(chat), title: optionalText(chat.name) };
    remember(id, facts);
    return facts;
  };

  return {
    known: (id) => chats.get(id) ?? null,
    remember,
    describe,
    async titleOf(id, scope) {
      try {
        return (await describe(id, scope)).title;
      } catch (error) {
        if (!isItemFailure(error)) throw error;
        return null;
      }
    },
    verdict: (id) => verdicts.get(id),
    judge: (id, reason) => verdicts.set(id, reason),
  };
}

/** 只有单聊会特别注明；本人不在的群不返回类型。 */
function kindOf(chat: Fields): RemoteConversationKind {
  return optionalText(chat.chat_mode) === "p2p" ? "direct" : "group";
}

export interface ListedChat extends ChatFacts {
  id: string;
  /** 单聊的对方；是机器人时为 null。 */
  peerId: string | null;
  dissolved: boolean;
}

export function readChat(value: unknown): ListedChat {
  const chat = fieldsOf(value);
  const kind = kindOf(chat);
  const isPerson = optionalText(chat.p2p_target_type) === "user";
  return {
    id: textOf(chat.chat_id),
    kind,
    title: optionalText(chat.name),
    peerId: kind === "direct" && isPerson ? optionalText(chat.p2p_target_id) : null,
    dissolved: optionalText(chat.chat_status)?.startsWith("dissolved") ?? false,
  };
}
