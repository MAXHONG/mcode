import type { WirePage } from "./wire.js";

/**
 * 消息的形状和 connector-sdk 的 messages.ts 里的同名类型一致，这里不重复写；Mcode 收到时逐字段核对。
 * 读一段时间时，平台说没有找全就先交出找到的，再用 detail 为 incomplete-search 的 platform-failed 结束。
 */
export interface MessageMethods {
  "messages/listConversations"(params: { cursor: string | null }): WirePage<unknown>;
  "messages/poll"(params: {
    from: number;
    to: number;
    cursor: string | null;
  }): WirePage<unknown> & {
    gaps: unknown[];
  };
  "messages/history"(params: {
    conversationId: string;
    threadId: string | null;
    before: number;
    limit: number;
  }): { items: unknown[] };
  "messages/refresh"(params: { messages: Array<{ conversationId: string; messageId: string }> }): {
    items: unknown[];
  };
  /** 一直到 $/cancel 才回应；期间用 messages/activity 和 messages/state 通知。提前回应表示断开了，会重新调用。 */
  "messages/watch"(params: Record<string, never>): Record<string, never>;
  "messages/send"(params: {
    conversationId: string;
    replyTo: string | null;
    threadId: string | null;
    text: string;
    idempotencyKey: string;
  }): unknown;
  "messages/confirmSend"(params: { receipt: string }): unknown;
}
