import { ConnectorError } from "@mcode/shared";
import type {
  RemoteConversationKind,
  RemoteMessage,
  RemoteMessageKind,
} from "../../connectors/messages.js";
import { isObject, type JsonObject, optionalText, requireObject } from "../shape.js";
import { parseBeijingTime } from "./beijingTime.js";

/** 消息所在的会话。话题的回复也算在群里。 */
export interface MessageHome {
  id: string;
  title: string | null;
  kind: RemoteConversationKind;
}

/** 本人在这个组织里的全部编号，消息里可能用其中任何一个。 */
export type SelfIds = ReadonlySet<string>;

const KINDS: Readonly<Record<string, RemoteMessageKind>> = {
  text: "text",
  markdown: "text",
  reply: "text",
  richtext: "text",
  image: "image",
  picture: "image",
  file: "file",
  audio: "audio",
  voice: "audio",
  card: "card",
  interactivecard: "card",
  actioncard: "card",
  feedcard: "card",
  link: "card",
  system: "system",
  notice: "system",
};
const PLACEHOLDERS: Partial<Record<RemoteMessageKind, string>> = {
  image: "[图片]",
  file: "[文件]",
  audio: "[语音]",
  card: "[卡片]",
  other: "[暂不支持的消息]",
};

/** 换成收件箱的消息。缺编号、时间说明接口变了，直接报错；其他字段缺了按“平台没给”处理。 */
export function toMessage(value: unknown, home: MessageHome, self: SelfIds): RemoteMessage {
  const raw = requireObject(value);
  const id = firstText(raw, "openMessageId", "messageId");
  if (!id) throw new ConnectorError("platform-changed");
  const senders = senderIds(raw);
  const mine = senders.some((sender) => self.has(sender));
  const encrypted = isEncrypted(raw);
  const kind = encrypted ? "encrypted" : messageKind(raw, senders);
  const body = encrypted ? "" : bodyText(raw);
  const forwarded = encrypted ? [] : forwardedLines(raw);
  const placeholder = forwarded.length > 0 ? "[聊天记录]" : (PLACEHOLDERS[kind] ?? "");
  const sentAt = parseBeijingTime(raw.createTime);
  const thread = firstText(raw, "threadId", "openConvThreadId");
  const quoted = isObject(raw.quotedMessage) ? raw.quotedMessage : null;
  const named = mine ? false : namesMe(raw, self);
  return {
    id,
    conversationId: home.id,
    conversationTitle: home.title,
    conversationKind: home.kind,
    threadId: thread === home.id ? null : thread,
    sender: { id: senders[0] ?? "", name: senderName(raw), kind: senderKind(raw) },
    mine,
    mentionsMe:
      (named !== false && listsMe(raw, self)) ||
      (quoted !== null && senderIds(quoted).some((sender) => self.has(sender))),
    mentionedDirectly: named,
    mentionsAll: mentionsEveryone(raw),
    sentAt,
    updatedAt: Math.max(sentAt, editedAt(raw) ?? 0),
    kind,
    text: [body || placeholder, ...forwarded].join("\n"),
    quote: quoted && {
      messageId: firstText(quoted, "openMessageId", "messageId"),
      senderName: senderName(quoted),
      text: isEncrypted(quoted) ? "" : bodyText(quoted),
    },
    attachments: kind === "file" ? fileNames(raw).map((name) => ({ name, sizeBytes: null })) : [],
    // 消息列表里没有“已撤回”，撤回的消息只是查不到。
    recalled: false,
    read: null,
  };
}

/** 是不是单独 @ 了本人。正文里除了 @所有人 还有别的 @，平台却没给名单时说不清，不给结论。 */
function namesMe(raw: JsonObject, self: SelfIds): boolean | undefined {
  const namesOthers = withoutEveryone(bodyText(raw)).includes("@");
  if (!Array.isArray(raw.atOpenDingTalkIds)) return namesOthers ? undefined : false;
  if (!listsMe(raw, self)) return false;
  // 官方没有说 @所有人 时名单里会不会列出每一个人：同时还 @ 了别人的，分不出是不是本人。
  if (mentionsEveryone(raw)) return namesOthers ? undefined : false;
  return true;
}

function listsMe(raw: JsonObject, self: SelfIds): boolean {
  return mentionedIds(raw).some((id) => self.has(id));
}

/** 平台不一定给 atAll，没给时看正文。 */
export function mentionsEveryone(raw: JsonObject): boolean {
  if (typeof raw.atAll === "boolean") return raw.atAll;
  const body = bodyText(raw);
  return withoutEveryone(body) !== body;
}

function withoutEveryone(body: string): string {
  return body.replace(/@(?:所有人|all(?![\w.-]))/giu, "");
}

export function mentionedIds(raw: JsonObject): string[] {
  const ids = raw.atOpenDingTalkIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** 发送者的编号有几种写法，第一个是最稳定的。 */
export function senderIds(raw: JsonObject): string[] {
  const nested = isObject(raw.sender) ? raw.sender : {};
  const ids = [
    firstText(raw, "senderOpenDingTalkId", "senderId"),
    firstText(nested, "openDingTalkId"),
    firstText(raw, "senderUserId", "senderStaffId"),
    firstText(nested, "userId"),
  ];
  return [...new Set(ids.filter((id) => id !== null))];
}

function senderName(raw: JsonObject): string | null {
  const name = isObject(raw.sender)
    ? firstText(raw.sender, "name", "nick", "displayName")
    : firstText(raw, "sender", "senderName");
  return name === "null" ? null : name;
}

/** 平台的取值没有公开清单，还可能是数字或者不给，只认说得清的。 */
function senderKind(raw: JsonObject): "user" | "app" | "unknown" {
  const type = firstText(raw, "senderType") ?? "";
  if (/robot|bot|app/iu.test(type)) return "app";
  return /^(?:user|staff|employee|person)$/iu.test(type) ? "user" : "unknown";
}

/** 没有发送者的当成系统消息：分不清是不是本人发的，就不能拿来提醒或自动回复。 */
function messageKind(raw: JsonObject, senders: readonly string[]): RemoteMessageKind {
  if (senders.length === 0) return "system";
  if (forwardedItems(raw).length > 0) return "text";
  const type = firstText(raw, "messageType", "msgType");
  if (type === null) return bodyText(raw) ? "text" : "other";
  return KINDS[type.toLowerCase()] ?? "other";
}

/** 正文是别人写的：每一段重复都有上限，否则一长串空格就能让匹配卡上几分钟。 */
const DOWNLOAD_HINT =
  /\s{0,8}注意：如需下载使用dws\s{1,8}(?:chat message download-media|drive download)命令下载/gu;
const MEDIA_LINK =
  /!?\[(图片|语音|视频|文件)?(?:消息)?\]\(\s{0,8}(?:media|file)[_-]?id\s{0,8}=[^)]{0,1000}\)/giu;
const FILE_LINE =
  /\[文件\]([^\r\n]{0,400}?)\s{1,8}file[_-]?id\s{0,8}[:=]\s{0,8}[^\s)\]}>,]{1,1000}/giu;

/** 去掉给命令行看的编号和下载说明，只留人能读的部分。 */
export function bodyText(raw: JsonObject): string {
  return (firstText(raw, "text", "content") ?? "")
    .replace(DOWNLOAD_HINT, "")
    .replace(MEDIA_LINK, (_all, name: string | undefined) => `[${name ?? "图片"}]`)
    .replace(FILE_LINE, (_all, name: string) => `[文件] ${name.trim()}`.trimEnd())
    .trim();
}

function fileNames(raw: JsonObject): string[] {
  const body = firstText(raw, "text", "content") ?? "";
  return [...body.matchAll(FILE_LINE)].map((match) => match[1]?.trim() ?? "").filter(Boolean);
}

/** 转发里还可以再套转发。太多、太深时后面的不列出，并写明。 */
const MAX_FORWARDED_LINES = 100;
const MAX_FORWARDED_DEPTH = 3;

function forwardedItems(raw: JsonObject): JsonObject[] {
  return Array.isArray(raw.forwarded) ? raw.forwarded.filter(isObject) : [];
}

/** 把合并转发里的每一条写成“姓名：正文”。不是合并转发时为空。 */
function forwardedLines(raw: JsonObject): string[] {
  const lines: string[] = [];
  let complete = true;
  const add = (parent: JsonObject, depth: number) => {
    for (const item of forwardedItems(parent)) {
      if (lines.length === MAX_FORWARDED_LINES || depth > MAX_FORWARDED_DEPTH) {
        complete = false;
        return;
      }
      const text = isEncrypted(item) ? "[加密消息，请在钉钉查看]" : bodyText(item);
      const name = senderName(item) ?? "未知人员";
      lines.push(`${"  ".repeat(depth - 1)}${name}：${text || PLACEHOLDERS.other}`);
      add(item, depth + 1);
    }
  };
  add(raw, 1);
  if (!complete) lines.push("（后面的内容没有列出，请在钉钉查看）");
  return lines;
}

/** 密文是 base64 加上“||版本||类型||长度”；dws 认出来时会把 text 换成固定的说明。 */
export function isEncrypted(raw: JsonObject): boolean {
  if (raw.contentDecrypted === true) return false;
  return [raw.text, raw.content].some(
    (value) =>
      typeof value === "string" &&
      (/^\[加密消息[^\]]*\]$/u.test(value.trim()) ||
        /^[A-Za-z0-9+/=\s]{8,}\|\|\d+\|\|[^|\s]+\|\|\d+$/u.test(value.trim())),
  );
}

function editedAt(raw: JsonObject): number | null {
  try {
    return parseBeijingTime(raw.updateTime);
  } catch {
    return null;
  }
}

function firstText(source: JsonObject, ...keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = optionalText(source, key);
    if (value) return value;
  }
  return null;
}
