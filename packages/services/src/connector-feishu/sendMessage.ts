import { ConnectorError, type ConnectorSendRefusal } from "@mcode/shared";
import type { ConnectorLogger } from "#src/connectors/driver.js";
import type { RemoteSendInput, RemoteSendResult } from "#src/connectors/messages.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { FeishuApiError } from "./apiErrors.js";
import type { ApiRequest } from "./apiRequest.js";
import type { MessageApi } from "./messageApi.js";
import { fieldsOf, optionalText, type Fields } from "./payload.js";
import type { PeopleNames } from "./people.js";

/** 平台的上限。 */
const MAX_KEY_CHARS = 50;
/** 用户在等结果；超时后还会用同一个去重标识再试一次。 */
const TIMEOUT_MS = 20_000;

export interface SendDeps {
  api: FeishuApi;
  messages: MessageApi;
  people: PeopleNames;
  logger: ConnectorLogger;
}

/** 以本人名义发一条文字。只在确定没有发出时抛错。 */
export async function sendMessage(
  { api, messages, people, logger }: SendDeps,
  input: RemoteSendInput,
  scope: CallScope,
): Promise<RemoteSendResult> {
  if (!input.idempotencyKey || input.idempotencyKey.length > MAX_KEY_CHARS)
    throw new ConnectorError("invalid-request");
  const refusedAsSuch = (error: unknown) => {
    throw asRefusal(error);
  };
  // 要在发送之前问清楚：发出去以后再问失败，就没法核对是不是以本人的名义。
  const self = await people.self(scope);
  const target = await targetOf(messages, input, scope).catch(refusedAsSuch);
  const sent = await api.deliver(requestOf(input, target), scope).catch(refusedAsSuch);
  const result = sent ? readSent(sent, self) : null;
  if (result) return { state: "sent", messageId: result };
  logger.warn("feishu send result unclear", { answered: sent !== null });
  return { state: "unknown" };
}

type SendTarget = { chatId: string } | { messageId: string; inThread: boolean };

/** 平台只能通过回复话题里的一条消息，把内容发进那个话题。 */
async function targetOf(
  messages: MessageApi,
  { conversationId, replyTo, threadId }: RemoteSendInput,
  scope: CallScope,
): Promise<SendTarget> {
  if (replyTo !== null) return { messageId: replyTo, inThread: threadId !== null };
  if (threadId === null) return { chatId: conversationId };
  const thread = { type: "thread", id: threadId } as const;
  const { value: first } = await messages
    .list(thread, { limit: 1, newestFirst: false }, scope)
    .next();
  const root = first?.[0];
  if (!root) throw refusal("quote-gone");
  return { messageId: root.id, inThread: true };
}

function requestOf({ text, idempotencyKey }: RemoteSendInput, target: SendTarget): ApiRequest {
  const message = {
    msg_type: "text",
    content: JSON.stringify({ text: asWritten(text) }),
    uuid: idempotencyKey,
  };
  const shared = { route: "message-send", method: "POST", timeoutMs: TIMEOUT_MS } as const;
  if ("chatId" in target)
    return {
      ...shared,
      path: "/im/v1/messages",
      query: { receive_id_type: "chat_id" },
      body: { receive_id: target.chatId, ...message },
    };
  return {
    ...shared,
    path: `/im/v1/messages/${encodeURIComponent(target.messageId)}/reply`,
    body: { ...message, reply_in_thread: target.inThread },
  };
}

/**
 * 平台会把 <at …> 当成 @ 某人，把成对的 **、<i>、<u>、<s> 和 [文字](网址) 换成样式和链接。发出去的要和
 * 用户确认的一模一样，所以在这些记号中间插一个看不见的零宽空格，让平台认不出来。
 */
function asWritten(text: string): string {
  return text.replace(/<(?=\/?(?:at|[ius])\b)|\*(?=\*[^]*\*\*)|\](?=\()/giu, "$&\u200b");
}

/** 平台说发出了：核对确实是以本人的名义。返回消息编号；对不上时为 null，请用户自己去看。 */
function readSent(message: Fields, self: string): string | null {
  try {
    const sender = fieldsOf(message.sender);
    const asSelf = sender.sender_type === "user" && sender.id === self;
    return asSelf ? optionalText(message.message_id) : null;
  } catch {
    return null;
  }
}

const REFUSALS: ReadonlyMap<number, ConnectorSendRefusal> = new Map([
  [230022, "blocked-content"],
  [230028, "blocked-content"],
  [230025, "too-long"],
  [230002, "needs-app"],
  [230018, "not-allowed"],
  [230027, "not-allowed"],
  [230035, "not-allowed"],
  [230038, "not-allowed"],
  [230071, "not-allowed"],
  [230072, "not-allowed"],
  [230075, "not-allowed"],
  [230013, "recipient-unavailable"],
  [230029, "recipient-unavailable"],
  [230053, "recipient-unavailable"],
  [230034, "conversation-gone"],
  [232006, "conversation-gone"],
  [232009, "conversation-gone"],
  [230011, "quote-gone"],
  [230019, "quote-gone"],
  [230050, "quote-gone"],
  [230054, "quote-gone"],
  [230110, "quote-gone"],
  [230111, "quote-gone"],
]);

/** 账号、授权和频率的问题原样抛出，其余换成“这条消息为什么没有发出去”。 */
function asRefusal(error: unknown): unknown {
  if (!(error instanceof FeishuApiError) || error.code === "permission-missing") return error;
  const detail = REFUSALS.get(error.platformCode);
  return detail ? refusal(detail, error.traceId) : error;
}

function refusal(detail: ConnectorSendRefusal, traceId?: string): ConnectorError {
  return new ConnectorError("message-refused", { detail, ...(traceId ? { traceId } : {}) });
}
