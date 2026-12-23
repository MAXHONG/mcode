import type { RemoteMessage, RemoteMessageKind } from "#src/connectors/messages.js";
import type { MessageLabels } from "./messageLabels.js";
import type { MessageRecord } from "./messageRecord.js";
import type { Fields } from "./payload.js";
import { renderRows, replaceMentions, type RichTextContext } from "./richText.js";

/** 一条消息转成的文字。 */
export interface MessageBody {
  kind: RemoteMessageKind;
  text: string;
  attachments: RemoteMessage["attachments"];
  mentionsAll: boolean;
}

export interface BodyNames {
  person(id: string): string | null;
  chat(id: string): string | null;
}

/** 合并转发的内容要另外取，由调用方补上；这里只给出开头那个标记。 */
export function readBody(
  record: MessageRecord,
  labels: MessageLabels,
  names: BodyNames,
): MessageBody {
  const { type, content } = record;
  const context: RichTextContext = {
    labels,
    mentions: record.mentions,
    nameOf: names.person,
    mentionsAll: false,
  };
  const only = (kind: RemoteMessageKind, text: string): MessageBody => ({
    kind,
    text,
    attachments: [],
    mentionsAll: context.mentionsAll,
  });
  const withFile = (kind: RemoteMessageKind, label: (name: string | null) => string) => {
    const name = str(content.file_name);
    return { ...only(kind, label(name)), attachments: attachmentOf(name) };
  };

  switch (type) {
    case "text":
      return only("text", replaceMentions(str(content.text) ?? "", context));
    case "post": {
      const files = filesOf(content);
      const lines = [postText(content, context), ...files.map((name) => labels.file(name))];
      return {
        ...only("text", lines.filter(Boolean).join("\n")),
        attachments: files.flatMap(attachmentOf),
      };
    }
    case "interactive":
      return only("card", titled(content, content.elements, context));
    case "merge_forward":
      return only("text", labels.forwarded);
    case "system":
      return only("system", systemText(content));
    case "image":
      return only("image", labels.image);
    case "file":
      return withFile("file", labels.file);
    case "folder":
      return withFile("file", labels.folder);
    case "media":
      return withFile("file", labels.video);
    case "audio": {
      const { duration } = content;
      const seconds =
        typeof duration === "number" ? Math.max(1, Math.round(duration / 1000)) : null;
      return only("audio", labels.audio(seconds));
    }
    case "sticker":
      return only("other", labels.sticker);
    case "hongbao":
      return only("other", labels.redPacket);
    case "share_chat":
      return only("other", labels.chatCard(names.chat(str(content.chat_id) ?? "")));
    case "share_user":
      return only("other", labels.personCard(names.person(str(content.user_id) ?? "")));
    case "location":
      return only("other", labels.place(str(content.name)));
    case "video_chat":
      return only("other", labels.meeting(str(content.topic)));
    case "share_calendar_event":
    case "calendar":
    case "general_calendar": {
      const { summary, start_time: start, end_time: end } = content;
      return only("other", labels.event(str(summary), timeOf(start), timeOf(end)));
    }
    case "todo": {
      const title = postText(rec(content.summary), context).replaceAll("\n", " ") || null;
      return only("other", labels.task(title, timeOf(content.due_time)));
    }
    case "vote": {
      const options = list(content.options).flatMap((option) => str(option) ?? []);
      return only("other", labels.poll(str(content.topic), options));
    }
    default:
      return only("other", labels.unsupported(type.slice(0, 40)));
  }
}

/** 可能按语言再包一层；同时有几种语言时内容是一样的。 */
function postText(content: Fields, context: RichTextContext): string {
  const localized = Object.values(content).find((value) => Array.isArray(rec(value).content));
  const post = Array.isArray(content.content) ? content : rec(localized);
  // 用 Markdown 写的那一份保留了列表和引用，另一份是平台简化过的。
  const complete = list(post.content_v2);
  return titled(post, complete.length > 0 ? complete : post.content, context);
}

function titled(content: Fields, rows: unknown, context: RichTextContext): string {
  const title = str(content.title);
  const heading = title && replaceMentions(title, context);
  return [heading, renderRows(rows, context)].filter(Boolean).join("\n");
}

/** 富文本下面的附件区，和各语言的内容并列。 */
function filesOf(content: Fields): string[] {
  return list(content.files).flatMap((file) => str(rec(file).file_name) ?? []);
}

function attachmentOf(name: string | null): RemoteMessage["attachments"] {
  return name ? [{ name, sizeBytes: null }] : [];
}

/** 模板里的 {from_user} 之类换成同名字段给出的名字。 */
function systemText(content: Fields): string {
  return (str(content.template) ?? "").replace(/\{(\w{1,40})\}/gu, (_, key: string) => {
    const value = content[key];
    if (Array.isArray(value)) return value.flatMap((item) => str(item) ?? []).join("、");
    return str(rec(value).text) ?? str(value) ?? "";
  });
}

/** 下面几个宽松地取正文里的字段：少了哪个就不写，不影响这条消息的其余部分。 */
function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function rec(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

function timeOf(value: unknown): number | null {
  const time = Number(value ?? Number.NaN);
  return Number.isFinite(time) && time > 0 ? time : null;
}
