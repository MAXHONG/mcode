import { ConnectorError } from "@mcode/shared";
import type { ConnectorLogger } from "#src/connectors/driver.js";
import {
  INCOMPLETE_SEARCH_DETAIL,
  type MessageRange,
  type RemoteMessage,
  type RemoteMessageBatch,
  type RemoteUnreadableReason,
} from "#src/connectors/messages.js";
import type { CallScope } from "./apiClient.js";
import type { ChatDirectory } from "./chatDirectory.js";
import { createExpiringMap } from "./expiringMap.js";
import { inGroups, type FoundMessage, type MessageApi } from "./messageApi.js";
import type { LocatedMessage, MessageAssembler } from "./messageAssembly.js";

const BATCH = 50;
/** 每次收取都和上一次重叠一段；看过的不再取，没有新消息时就只有搜索那一次请求。 */
const SEEN_KEPT_MS = 60 * 60_000;
const MAX_SEEN = 2_000;
const SECOND_MS = 1_000;
/** 平台说没有搜全时拆开再搜，拆到这么短为止。 */
const SHORTEST_SPLIT_MS = 60_000;

export interface MessagePollDeps {
  messages: MessageApi;
  assembler: MessageAssembler;
  chats: ChatDirectory;
  logger: ConnectorLogger;
  now(): number;
}

export interface MessagePoll {
  read(range: MessageRange, scope: CallScope): AsyncIterable<RemoteMessageBatch>;
}

type Seen =
  | { state: "read"; message: RemoteMessage }
  /** message 只有时间、会话和发送者；平台没有说为什么读不到时 reason 为 null。 */
  | { state: "unreadable"; message: RemoteMessage; reason: RemoteUnreadableReason | null }
  /** 搜到之后、取正文之前撤回了。 */
  | { state: "recalled" };

/** 用平台的搜索按时间段找消息，一次请求就能知道所有会话有没有新的。 */
export function createMessagePoll(deps: MessagePollDeps): MessagePoll {
  const { messages, assembler, chats, logger } = deps;
  const seen = createExpiringMap<string, Seen>({
    now: deps.now,
    ttlMs: SEEN_KEPT_MS,
    limit: MAX_SEEN,
  });

  const search = async (range: MessageRange, scope: CallScope) => {
    const found = new Map<string, FoundMessage>();
    let complete = true;
    // 搜索只精确到秒，不知道两端算不算在内：各放宽一秒，取到正文后再按毫秒筛。
    const wide = {
      from: Math.floor(range.from / SECOND_MS) * SECOND_MS - SECOND_MS,
      to: Math.ceil(range.to / SECOND_MS) * SECOND_MS + SECOND_MS,
    };
    for await (const page of messages.search(wide, null, scope)) {
      for (const item of page.found) found.set(item.id, item);
      complete &&= page.complete;
    }
    return { found, complete };
  };

  /** 平台说没有搜全的分成两段再搜。最短的一段也搜不全时不再往下拆，剩下的各搜一次就算。 */
  const find = async (range: MessageRange, scope: CallScope) => {
    const all = new Map<string, FoundMessage>();
    const pending = [range];
    let complete = true;
    for (let part = pending.pop(); part; part = pending.pop()) {
      const result = await search(part, scope);
      for (const [id, item] of result.found) all.set(id, item);
      if (result.complete) continue;
      const { from, to } = part;
      if (complete && to - from > SHORTEST_SPLIT_MS) {
        const middle = from + Math.floor((to - from) / 2);
        pending.push({ from: middle, to }, { from, to: middle });
      } else complete = false;
    }
    return { found: [...all.values()].toSorted((a, b) => a.sentAt - b.sentAt), complete };
  };

  /** 只取没看过的；取到的都记下来，包括放宽那一秒里不属于这一段的。 */
  const readGroup = async (group: readonly FoundMessage[], scope: CallScope): Promise<Seen[]> => {
    const results = new Map<string, Seen>();
    const note = (item: FoundMessage, result: Seen) => {
      // 不知道为什么读不到的可能只是一时的，不记下来，下次重叠到时再取。
      if (result.state !== "unreadable" || result.reason) seen.set(keyOf(item), result);
      results.set(item.id, result);
    };
    const unseen = group.filter((item) => {
      const known = seen.get(keyOf(item));
      if (known) results.set(item.id, known);
      return !known;
    });
    if (unseen.length > 0) {
      const ids = unseen.map(({ id }) => id);
      const fetched = await messages.fetch(ids, scope);
      const located: LocatedMessage[] = [];
      for (const item of unseen) {
        const { conversationId, direct } = item;
        const result = fetched.get(item.id);
        if (result?.state === "read") {
          const kind = direct ? "direct" : "group";
          located.push({ record: result.record, conversationId, kind });
        } else if (result?.state === "recalled") {
          note(item, result);
        }
      }
      const assembled = await assembler.assemble(located, { withReadState: true }, scope);
      const byId = new Map(assembled.map((message) => [message.id, message]));
      for (const item of unseen) {
        const message = byId.get(item.id);
        if (message) note(item, { state: "read", message });
      }
      const missing = unseen.filter(({ id }) => !results.has(id));
      const stubs = await assembler.placeholders(missing, scope);
      for (const [index, item] of missing.entries()) {
        const result = fetched.get(item.id);
        const reason = result?.state === "unreadable" ? result.reason : null;
        note(item, { state: "unreadable", message: stubs[index]!, reason });
      }
    }
    return [...results.values()];
  };

  const batchOf = (results: readonly Seen[], { from, to }: MessageRange): RemoteMessageBatch => {
    const received: RemoteMessage[] = [];
    const gaps = new Map<string, RemoteUnreadableReason>();
    for (const result of results) {
      if (result.state !== "read") continue;
      const { conversationId, conversationKind: kind, conversationTitle: title } = result.message;
      received.push(result.message);
      chats.judge(conversationId, null);
      chats.remember(conversationId, { kind, title });
    }
    for (const result of results) {
      if (result.state !== "unreadable") continue;
      const { conversationId } = result.message;
      // 平台说了原因、这个会话近来又一条都没读到过，才算整个会话读不到；否则只是这一条，给一条占位的。
      if (result.reason && chats.verdict(conversationId) !== null) {
        chats.judge(conversationId, result.reason);
        gaps.set(conversationId, result.reason);
      } else received.push(result.message);
    }
    return {
      messages: received
        .filter(({ sentAt }) => sentAt >= from && sentAt < to)
        .toSorted((a, b) => a.sentAt - b.sentAt),
      gaps: [...gaps].map(([conversationId, reason]) => ({ conversationId, reason })),
    };
  };

  return {
    async *read(range, scope) {
      const { found, complete } = await find(range, scope);
      for (const group of inGroups(found, BATCH))
        yield batchOf(await readGroup(group, scope), range);
      if (complete) return;
      // 找到的已经交出去了；没有找全就不能算读完，下次再从头读这一段。
      logger.warn("feishu message search incomplete", { found: found.length });
      throw new ConnectorError("platform-failed", { detail: INCOMPLETE_SEARCH_DETAIL });
    },
  };
}

/** 编辑过的要重新取。 */
function keyOf({ id, updatedAt }: FoundMessage): string {
  return `${id}:${updatedAt}`;
}
