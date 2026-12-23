import type { RemoteMessage } from "#src/connectors/messages.js";
import {
  fieldsOf,
  flagOf,
  listOf,
  millisecondsOf,
  optionalText,
  textOf,
  type Fields,
} from "./payload.js";

export interface MessageMention {
  /** 正文里的占位符，例如 @_user_1。 */
  key: string;
  id: string;
  name: string | null;
}

/** 平台返回的一条消息，正文还没有转成文字。 */
export interface MessageRecord {
  id: string;
  type: string;
  /** 正文是写在字符串里的 JSON；有几类消息只是一句固定的话，这时没有字段。 */
  content: Fields;
  sentAt: number;
  updatedAt: number;
  recalled: boolean;
  threadId: string | null;
  /** 回复的是哪一条。 */
  parentId: string | null;
  /** 在合并转发里时，外面那一条。 */
  containerId: string | null;
  sender: RemoteMessage["sender"];
  mentions: readonly MessageMention[];
}

export function readMessage(value: unknown): MessageRecord {
  const item = fieldsOf(value);
  const type = textOf(item.msg_type);
  const sentAt = millisecondsOf(item.create_time);
  const recalled = flagOf(item.deleted ?? false);
  const changed = recalled || flagOf(item.updated ?? false);
  return {
    id: textOf(item.message_id),
    type,
    content: recalled ? {} : contentOf(item.body),
    sentAt,
    updatedAt: changed ? Math.max(sentAt, millisecondsOf(item.update_time)) : sentAt,
    recalled,
    threadId: optionalText(item.thread_id),
    parentId: optionalText(item.parent_id),
    containerId: optionalText(item.upper_message_id),
    sender: senderOf(item.sender, type),
    mentions: listOf(item.mentions ?? []).map(mentionOf),
  };
}

/** 外面的格式变了要报错；正文读不懂只影响这一条，按没有内容处理，不挡住别的消息。 */
function contentOf(body: unknown): Fields {
  const text = optionalText(fieldsOf(body).content);
  if (text === null) return {};
  try {
    return fieldsOf(JSON.parse(text));
  } catch {
    return { text };
  }
}

function senderOf(value: unknown, type: string): RemoteMessage["sender"] {
  const sender = fieldsOf(value ?? {});
  const kind = sender.sender_type;
  if (kind === "user" || kind === "app")
    return { id: textOf(sender.id), kind, name: optionalText(sender.sender_name) };
  // 系统消息和匿名消息没有发送人的编号。
  if (type !== "system") textOf(kind);
  return { id: optionalText(sender.id) ?? "", kind: "unknown", name: null };
}

function mentionOf(value: unknown): MessageMention {
  const mention = fieldsOf(value);
  return {
    key: textOf(mention.key),
    id: optionalText(mention.id) ?? "",
    name: optionalText(mention.name),
  };
}
