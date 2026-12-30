/**
 * 消息能力。没有声明 messages 的连接器不用看这里。
 *
 * 发送必须由用户本人确认，或者是他设置过的自动回复，Mcode 才会调用 send。不确定有没有发出去时返回 unknown，
 * 绝不能自己重发。读不到的会话要如实说明原因，不能当作没有消息。
 */
export interface ConnectorMessages {
  /** 本人能看到的会话，包括读不到内容的。中途失败必须抛错。 */
  listConversations(signal: AbortSignal): AsyncIterable<readonly RemoteConversation[]>;
  /**
   * 读出时间段内的全部消息（含 from，不含 to），包括本人发的。正常结束表示这一段读完整了；
   * 中途失败必须抛错。个别会话读不到时放进 gaps，不影响其他会话。
   * to 可能比平台的现在晚几分钟（两边的钟不一样准），照常查，不要自己截短。平台说没有找全时，
   * 先交出找到的，再抛 new ConnectorError("platform-failed", { detail: "incomplete-search" })。
   */
  poll(range: MessageRange, signal: AbortSignal): AsyncIterable<RemoteMessageBatch>;
  /** 一个会话里某个时间之前最近的消息，按时间从早到晚。 */
  history(input: RemoteHistoryInput, signal: AbortSignal): Promise<RemoteMessage[]>;
  /** 这些消息现在的样子，用来发现编辑和撤回。查不到结果的不返回，不能当作撤回。 */
  refresh(messages: readonly RemoteMessageRef[], signal: AbortSignal): Promise<RemoteMessageNow[]>;
  /**
   * 实时提醒：有新消息时调用 onActivity，由 Mcode 去补拉，因此不带内容。一直运行到 signal 中止，
   * 断线自己重连。平台拒绝订阅时抛错，Mcode 改为定时收取。
   */
  watch?(handlers: RemoteWatchHandlers, signal: AbortSignal): Promise<void>;
  /**
   * 以本人名义发送。确定没有发出时抛 ConnectorError，其余情况都在返回值里说明。
   * 只有这些错误码算“确定没有发出”，抛别的一律按 unknown 处理：message-refused、signed-out、
   * permission-missing、blocked-by-admin、rate-limited、quota-exceeded、credential-unavailable、
   * not-found、invalid-request。
   */
  send(input: RemoteSendInput, signal: AbortSignal): Promise<RemoteSendResult>;
  /** 平台收下了但还没有确认送达时，用 receipt 再查一次。 */
  confirmSend?(receipt: string, signal: AbortSignal): Promise<RemoteSendResult>;
}

/** 毫秒，含 from，不含 to。 */
export interface MessageRange {
  from: number;
  to: number;
}

/** encrypted 加密会话；restricted 保密或禁止读取；needs-app 要先把应用加进群；no-access 没有权限。 */
export type RemoteUnreadableReason = "encrypted" | "restricted" | "needs-app" | "no-access";

export interface RemoteConversation {
  id: string;
  title: string;
  kind: "direct" | "group";
  /** 本人设置了免打扰；平台不提供时为 false。 */
  muted: boolean;
  /** 在平台里打开它的链接。 */
  url: string | null;
  unreadable: RemoteUnreadableReason | null;
}

export interface RemoteMessageBatch {
  messages: readonly RemoteMessage[];
  gaps: ReadonlyArray<{ conversationId: string; reason: RemoteUnreadableReason }>;
}

export interface RemoteMessage {
  id: string;
  conversationId: string;
  /** 会话列表里还没有它时用来登记；平台没有给时为 null。 */
  conversationTitle: string | null;
  conversationKind: "direct" | "group";
  threadId: string | null;
  sender: { id: string; name: string | null; kind: "user" | "app" | "unknown" };
  mine: boolean;
  /** 单独 @ 了本人，或引用、回复了本人的消息。 */
  mentionsMe: boolean;
  /**
   * 只有真的 @ 了本人才为 true：@所有人、引用和回复都不算；平台说不清时不给。群里的自动回复只认它。
   */
  mentionedDirectly?: boolean;
  mentionsAll: boolean;
  sentAt: number;
  /** 被编辑过时为编辑时间，否则等于 sentAt。 */
  updatedAt: number;
  kind: "text" | "image" | "file" | "audio" | "card" | "system" | "encrypted" | "other";
  /** 转成纯文字的正文；图片、文件等写成“[图片]”“[文件] 名称”。 */
  text: string;
  quote: { messageId: string | null; senderName: string | null; text: string } | null;
  attachments: ReadonlyArray<{ name: string; sizeBytes: number | null }>;
  recalled: boolean;
  /** 本人在平台里读过了；平台不提供时为 null。 */
  read: boolean | null;
}

export interface RemoteMessageRef {
  conversationId: string;
  messageId: string;
}

export type RemoteMessageNow =
  | { messageId: string; recalled: true }
  | { messageId: string; recalled: false; message: RemoteMessage };

export interface RemoteHistoryInput {
  conversationId: string;
  threadId: string | null;
  /** 毫秒，不含。 */
  before: number;
  limit: number;
}

export interface RemoteWatchHandlers {
  onActivity(): void;
  onState(state: "live" | "reconnecting"): void;
}

export interface RemoteSendInput {
  conversationId: string;
  /** 引用回复；平台不支持时只发正文。 */
  replyTo: string | null;
  threadId: string | null;
  text: string;
  /** 同一次发送始终用同一个值；平台支持去重时传给平台。 */
  idempotencyKey: string;
}

/** sent 平台确认发出了；accepted 平台收下了，还没有确认送达；unknown 不知道有没有发出。 */
export type RemoteSendResult =
  | { state: "sent"; messageId: string | null }
  | { state: "accepted"; receipt: string }
  | { state: "unknown" };
