import { ConnectorError } from "@mcode/shared";
import { beijingInstant, beijingTime } from "./beijingTime.js";

/**
 * 允许执行的全部命令，只能从这里拿到。dws 还能改文档、管理群、撤回和删除消息，那些一概不接；
 * 会写入的只有登录、退出、发送和回复，都由用户的动作触发。
 */
export interface DwsCommand {
  /** 进日志的名字，不带参数。 */
  readonly name: string;
  readonly args: readonly string[];
}

const JSON_OUTPUT = ["-f", "json"] as const;
const command = (name: string, ...args: readonly string[]): DwsCommand => ({ name, args });

/** id 来自平台返回。以 - 开头会被当成选项，逗号会被拆成几个。 */
export function safeId(value: string): string {
  if (!/^[^\s,-][^\s,]{0,255}$/u.test(value)) throw new ConnectorError("platform-changed");
  return value;
}

/** 每条命令翻这么多页就先返回：读到的先落库，取消和失败时也不会白读太多。 */
export const PAGES_PER_CALL = 5;
export const MESSAGES_PER_PAGE = 100;

const paged = (cursor: string | null) => [
  "--page-all",
  "--page-limit",
  String(PAGES_PER_CALL),
  ...(cursor ? [`--cursor=${safeCursor(cursor)}`] : []),
];

/** 游标是平台给的不透明文字，长短和开头都没有约定，只要能原样放进一个参数。 */
function safeCursor(value: string): string {
  if (!/^[^\s\p{Cc}]{1,8192}$/u.test(value)) throw new ConnectorError("platform-changed");
  return value;
}

export const dws = {
  version: () => command("version", "--version"),
  logIn: () => command("login", "auth", "login", "--device", "--no-browser", "--format", "json"),
  authStatus: () => command("auth-status", "auth", "status", ...JSON_OUTPUT),
  logOut: () => command("logout", "auth", "logout"),

  /** 按消息里的编号查这个人；机器人和公司以外的人查不到。 */
  identifyPerson: (openId: string) =>
    command(
      "contact-identify",
      "contact",
      "user",
      "get-by-open-dingtalk-id",
      "--id",
      safeId(openId),
      ...JSON_OUTPUT,
    ),
  findPerson: (userId: string) =>
    command(
      "contact-search",
      "contact",
      "user",
      "search",
      "--query",
      safeId(userId),
      ...JSON_OUTPUT,
    ),

  /** 登录后真的读一次，只为知道让不让读。 */
  probe: () => command("probe", "chat", "list-all-conversations", "--limit", "1", ...JSON_OUTPUT),
  listConversations: (cursor: string | null, excludeMuted: boolean) =>
    command(
      "conversation-list",
      "chat",
      "list-all-conversations",
      "--limit",
      "100",
      ...paged(cursor),
      ...(excludeMuted ? ["--exclude-muted"] : []),
      ...JSON_OUTPUT,
    ),

  /** 全部会话在一段时间里的消息。时间按北京时间传，两端都取整到秒并向外扩。 */
  listMessages: (from: number, to: number, cursor: string | null) =>
    command(
      "message-list-all",
      "chat",
      "message",
      "list-all",
      "--start",
      beijingTime(from),
      "--end",
      beijingTime(to, "up"),
      "--limit",
      String(MESSAGES_PER_PAGE),
      ...paged(cursor),
      "--no-reactions",
      ...JSON_OUTPUT,
    ),
  /** 这段时间里 @ 了本人的消息。 */
  listMentions: (from: number, to: number, cursor: string | null) =>
    command(
      "message-list-mentions",
      "chat",
      "message",
      "list-mentions",
      "--start",
      beijingInstant(from),
      "--end",
      beijingInstant(to, "up"),
      "--limit",
      String(MESSAGES_PER_PAGE),
      ...paged(cursor),
      ...JSON_OUTPUT,
    ),
  /**
   * 一个会话在一段时间里的全部消息。底层不会把消息标成已读。会话编号只能用 --conversation-id 传：
   * --group 遇到它不认识的编号会当成群名去搜，读到的可能是另一个群。
   */
  readConversation: (conversationId: string, from: number, to: number) =>
    command(
      "conversation-messages",
      "chat",
      "+chat-messages",
      "--conversation-id",
      safeId(conversationId),
      "--start",
      beijingTime(from),
      "--end",
      beijingTime(to, "up"),
      "--order",
      "asc",
      "--limit",
      String(MESSAGES_PER_PAGE),
      "--page-all",
      "--page-limit",
      "500",
      "--no-reactions",
      ...JSON_OUTPUT,
    ),
  /** 某个时间之前最近的消息。 */
  readBefore: (conversationId: string, before: number, limit: number) =>
    command(
      "conversation-history",
      "chat",
      "+chat-messages",
      "--conversation-id",
      safeId(conversationId),
      "--time",
      beijingTime(before, "up"),
      "--direction",
      "older",
      "--limit",
      String(limit),
      "--no-reactions",
      ...JSON_OUTPUT,
    ),
  readThreadBefore: (conversationId: string, threadId: string, before: number, limit: number) =>
    command(
      "thread-history",
      "chat",
      "+thread-replies",
      "--group",
      safeId(conversationId),
      "--thread-id",
      safeId(threadId),
      "--time",
      beijingTime(before, "up"),
      "--limit",
      String(limit),
      "--no-reactions",
      ...JSON_OUTPUT,
    ),
  getMessages: (messageIds: readonly string[]) =>
    command(
      "message-get",
      "chat",
      "message",
      "list-by-ids",
      "--msg-ids",
      messageIds.map(safeId).join(","),
      ...JSON_OUTPUT,
    ),

  /** 正文从 stdin 进。只用纯文字：--markdown 会读取正文里提到的本机图片并上传。 */
  send: (to: { conversationId: string } | { personId: string }, key: string) =>
    command(
      "message-send",
      "chat",
      "+messages-send",
      "--as",
      "user",
      ...("personId" in to
        ? ["--open-dingtalk-id", safeId(to.personId)]
        : ["--group", safeId(to.conversationId)]),
      "--text",
      "-",
      "--body-stdin",
      "--idempotency-key",
      safeId(key),
      ...JSON_OUTPUT,
    ),
  reply: (conversationId: string, messageId: string, key: string) =>
    command(
      "message-reply",
      "chat",
      "+messages-reply",
      "--group",
      safeId(conversationId),
      "--message-id",
      safeId(messageId),
      "--content",
      "-",
      "--body-stdin",
      "--idempotency-key",
      safeId(key),
      ...JSON_OUTPUT,
    ),
  /** 只算出要发什么，不发送。 */
  rehearsed: ({ name, args }: DwsCommand) => command(`${name}-rehearsal`, ...args, "--dry-run"),
  /** 用户已经在 Mcode 里确认过。 */
  confirmed: ({ name, args }: DwsCommand) => command(name, ...args, "--yes"),
  sendStatus: (taskId: string) =>
    command(
      "send-status",
      "chat",
      "message",
      "query-send-status",
      "--open-task-id",
      safeId(taskId),
      ...JSON_OUTPUT,
    ),

  findBots: (query: string) =>
    command(
      "bot-search",
      "chat",
      "bot",
      "find",
      `--query=${query}`,
      "--limit",
      "20",
      ...JSON_OUTPUT,
    ),
  /** 和一个人（包括机器人）的单聊里，一段时间里的全部消息。 */
  readDirect: (personId: string, from: number, to: number) =>
    command(
      "direct-messages",
      "chat",
      "+chat-messages",
      "--open-dingtalk-id",
      safeId(personId),
      "--start",
      beijingTime(from),
      "--end",
      beijingTime(to, "up"),
      "--order",
      "asc",
      "--page-all",
      "--page-limit",
      "20",
      "--no-reactions",
      ...JSON_OUTPUT,
    ),

  watch: () =>
    command(
      "watch",
      "event",
      "consume",
      "user_im_message_receive_group_all",
      "user_im_message_receive_o2o_all",
      "--flatten",
      "-f",
      "ndjson",
    ),
} as const;
