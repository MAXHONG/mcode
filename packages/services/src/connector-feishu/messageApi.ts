import type { RemoteUnreadableReason } from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { isRecalled, isUnknownMessage, unreadableReason } from "./messageErrors.js";
import { readMessage, type MessageRecord } from "./messageRecord.js";
import {
  eachPage,
  fieldsOf,
  flagOf,
  isoTimeOf,
  listOf,
  optionalText,
  pageOf,
  textOf,
  type Page,
} from "./payload.js";
import type { UndocumentedRoutes } from "./undocumentedRoutes.js";

/** 以下都是平台一次能给的上限。 */
const SEARCH_PAGE = 30;
const LIST_PAGE = 50;
const BATCH = 50;
const SINGLES_AT_ONCE = 4;

/** 搜索只给出位置，正文要另外取。时间只精确到秒。 */
export interface FoundMessage {
  id: string;
  conversationId: string;
  direct: boolean;
  senderId: string | null;
  sentAt: number;
  updatedAt: number;
}

export type FetchedMessage =
  | { state: "read"; record: MessageRecord }
  | { state: "recalled" }
  | { state: "unreadable"; reason: RemoteUnreadableReason };

export interface MessageContainer {
  type: "chat" | "thread";
  id: string;
}

export interface MessageApi {
  /** 时间段内本人看得到的消息，一页一页给；complete 为 false 表示平台说这次没有搜全。 */
  search(
    range: { from: number; to: number },
    chatType: "p2p" | null,
    scope: CallScope,
  ): AsyncGenerator<{ found: FoundMessage[]; complete: boolean }, void, undefined>;
  /** 按编号取正文。平台没有给、又不知道原因的不在结果里。 */
  fetch(ids: readonly string[], scope: CallScope): Promise<Map<string, FetchedMessage>>;
  /** 单独取一条。合并转发时后面跟着里面的每一条。 */
  fetchOne(id: string, scope: CallScope): Promise<MessageRecord[]>;
  /** 从新到旧。before 是毫秒，只能大致缩小范围；话题不支持。 */
  list(
    container: MessageContainer,
    options: { before?: number; limit: number; newestFirst: boolean },
    scope: CallScope,
  ): AsyncGenerator<MessageRecord[], void, undefined>;
  /** 本人读过没有；接口不可用时为 null。 */
  readStates(ids: readonly string[], scope: CallScope): Promise<Map<string, boolean> | null>;
}

export function createMessageApi(api: FeishuApi, undocumented: UndocumentedRoutes): MessageApi {
  const fetchOne = async (id: string, scope: CallScope) => {
    const data = await api.data(
      {
        route: "message-get",
        path: `/im/v1/messages/${encodeURIComponent(id)}`,
        query: { with_sender_name: "true" },
      },
      scope,
    );
    return listOf(data.items).map(readMessage);
  };

  const fetchBatch = (ids: readonly string[], scope: CallScope) =>
    undocumented.attempt("message-batch", async () => {
      const data = await api.data(
        {
          route: "message-batch",
          path: "/im/v1/messages/mget",
          query: { message_ids: ids, with_sender_name: "true" },
        },
        scope,
      );
      return listOf(data.items ?? []).map(readMessage);
    });

  const fetchSingly = async (id: string, scope: CallScope): Promise<FetchedMessage | null> => {
    try {
      const record = (await fetchOne(id, scope)).find((item) => item.id === id);
      return record ? { state: "read", record } : null;
    } catch (error) {
      if (isRecalled(error)) return { state: "recalled" };
      const reason = unreadableReason(error);
      if (reason) return { state: "unreadable", reason };
      if (isUnknownMessage(error)) return null;
      throw error;
    }
  };

  return {
    async *search({ from, to }, chatType, scope) {
      let complete = true;
      const pages = eachPage(async (pageToken): Promise<Page> => {
        const data = await api.data(
          {
            route: "message-search",
            method: "POST",
            path: "/im/v1/messages/search",
            query: { user_id_type: "open_id", page_size: SEARCH_PAGE, page_token: pageToken },
            body: {
              query: "",
              filter: {
                time_range: { start_time: isoSeconds(from), end_time: isoSeconds(to) },
                ...(chatType ? { chat_type: chatType } : {}),
              },
            },
          },
          scope,
        );
        const { notice, ...rest } = data;
        complete = optionalText(notice) === null;
        return pageOf(rest, "items");
      });
      for await (const items of pages) yield { found: items.map(readFound), complete };
    },

    async fetch(ids, scope) {
      const fetched = new Map<string, FetchedMessage>();
      const unique = [...new Set(ids)];
      for (const batch of inGroups(unique, BATCH)) {
        const wanted = new Set(batch);
        for (const record of (await fetchBatch(batch, scope)) ?? [])
          if (wanted.has(record.id)) fetched.set(record.id, { state: "read", record });
      }
      // 批量接口不说明为什么少了哪条，逐条问才知道是撤回了还是没有权限。
      const left = unique.filter((id) => !fetched.has(id));
      for (const group of inGroups(left, SINGLES_AT_ONCE)) {
        const results = await Promise.all(group.map((id) => fetchSingly(id, scope)));
        for (const [index, result] of results.entries())
          if (result) fetched.set(group[index]!, result);
      }
      return fetched;
    },

    fetchOne,

    async *list(container, { before, limit, newestFirst }, scope) {
      const pages = eachPage(async (pageToken) => {
        const data = await api.data(
          {
            route: "message-list",
            path: "/im/v1/messages",
            query: {
              container_id_type: container.type,
              container_id: container.id,
              end_time: before === undefined ? null : Math.ceil(before / 1000),
              sort_type: newestFirst ? "ByCreateTimeDesc" : "ByCreateTimeAsc",
              page_size: Math.min(LIST_PAGE, limit),
              page_token: pageToken,
              with_sender_name: "true",
            },
          },
          scope,
        );
        return pageOf(data, "items");
      });
      for await (const items of pages) yield items.map(readMessage);
    },

    async readStates(ids, scope) {
      const states = new Map<string, boolean>();
      for (const batch of inGroups(ids, BATCH)) {
        const items = await undocumented.attempt("message-read", async () => {
          const data = await api.data(
            {
              route: "message-read",
              method: "POST",
              path: "/im/v1/messages/read_status",
              body: { message_ids: batch },
            },
            scope,
          );
          return listOf(data.items ?? []).map((value) => {
            const item = fieldsOf(value);
            return [textOf(item.message_id), flagOf(item.is_read)] as const;
          });
        });
        if (!items) return null;
        for (const [id, read] of items) states.set(id, read);
      }
      return states;
    },
  };
}

function readFound(value: unknown): FoundMessage {
  const meta = fieldsOf(fieldsOf(value).meta_data);
  const sentAt = isoTimeOf(meta.create_time);
  return {
    id: textOf(meta.message_id),
    conversationId: textOf(meta.chat_id),
    direct: flagOf(meta.is_p2p_chat ?? false),
    senderId: optionalText(meta.from_id),
    sentAt,
    updatedAt: meta.update_time ? isoTimeOf(meta.update_time) : sentAt,
  };
}

/** 平台不接受毫秒。 */
function isoSeconds(at: number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/u, "Z");
}

export function* inGroups<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let start = 0; start < items.length; start += size) yield items.slice(start, start + size);
}
