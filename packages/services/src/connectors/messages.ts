import type { ConnectorIssue, ConnectorText } from "@mcode/shared";

/** poll 没有读全的原因：后面的时间段照常读，但进度不前移，下次从这一段重新读。 */
export const INCOMPLETE_SEARCH_DETAIL = "incomplete-search";

/**
 * 连接器的消息能力，由驱动实现。收件箱只通过下面的 ConnectorMessaging 使用它，不认识具体产品。
 * 规则见 docs/inbox/2026-12-23-inbox-spec.md 第 3、5、8 节。
 *
 * 和文档的授权互相独立：只有消息的授权失效时，用 reportGrants 报告后抛 permission-missing，
 * 不能抛 signed-out（它会让整个账号退出）。
 */
export interface ConnectorMessages {
  /** 本人能看到的会话，包括读不到内容的。每批最多 200 个；中途失败必须抛错。 */
  listConversations(signal: AbortSignal): AsyncIterable<readonly RemoteConversation[]>;
  /**
   * 读出时间段内的全部消息（含 from，不含 to），包括本人发的。正常结束表示这一段读完整了；
   * 中途失败必须抛错。个别会话读不到时放进 gaps，不影响其他会话。
   * 平台说没有找全时，先交出找到的，再抛 detail 为 INCOMPLETE_SEARCH_DETAIL 的 platform-failed。
   */
  poll(range: MessageRange, signal: AbortSignal): AsyncIterable<RemoteMessageBatch>;
  /** 一个会话里某个时间之前最近的消息，按时间从早到晚。 */
  history(input: RemoteHistoryInput, signal: AbortSignal): Promise<RemoteMessage[]>;
  /** 这些消息现在的样子，用来发现编辑和撤回。最多 50 条；查不到结果的不返回，不能当作撤回。 */
  refresh(messages: readonly RemoteMessageRef[], signal: AbortSignal): Promise<RemoteMessageNow[]>;
  /**
   * 实时提醒。有新消息时调用 onActivity，由核心去补拉，因此不带内容。一直运行到 signal 中止；
   * 断线自动重连。平台拒绝订阅时抛错，核心改为定时收取。
   */
  watch?(handlers: RemoteWatchHandlers, signal: AbortSignal): Promise<void>;
  /** 以本人名义发送。确定没有发出时抛 ConnectorError，其余情况都在返回值里说明。 */
  send(input: RemoteSendInput, signal: AbortSignal): Promise<RemoteSendResult>;
  /** 平台收下了但还没有确认送达时，用 receipt 再查一次。 */
  confirmSend?(receipt: string, signal: AbortSignal): Promise<RemoteSendResult>;
  readonly agents?: ConnectorAgents;
}

/** 向可以单聊的机器人、数字员工提问。实验能力。 */
export interface ConnectorAgents {
  /** 只能按名字搜，不保证列全。 */
  search(query: string, signal: AbortSignal): Promise<{ items: RemoteAgent[]; more: boolean }>;
  /** 以本人名义发一条消息，发送规则和 send 相同。 */
  ask(
    input: { agentId: string; text: string; idempotencyKey: string },
    signal: AbortSignal,
  ): Promise<RemoteSendResult>;
  /** 从 after 起它回复的全部消息，按时间从早到晚；同一条会随生成变化。 */
  replies(input: { agentId: string; after: number }, signal: AbortSignal): Promise<RemoteReply[]>;
}

export interface RemoteAgent {
  id: string;
  name: string;
  /** 平台编号，用来区分同名的。 */
  code: string | null;
}

export interface RemoteReply {
  id: string;
  sentAt: number;
  /** 读不到正文时为空字符串。 */
  text: string;
  readable: boolean;
  /**
   * 平台给出的生成进度。needs-confirm：它在等用户到平台里确认；没有给或不认识时为 null，
   * 由调用方按多久没有变化来判断。
   */
  progress: "running" | "finished" | "failed" | "aborted" | "timed-out" | "needs-confirm" | null;
}

/** 毫秒，含 from，不含 to。 */
export interface MessageRange {
  from: number;
  to: number;
}

export interface RemoteConversation {
  id: string;
  title: string;
  kind: RemoteConversationKind;
  /** 本人设置了免打扰；平台不提供时为 false。 */
  muted: boolean;
  /** 在平台里打开它的链接。 */
  url: string | null;
  /** 读不到内容的原因；没有试过、平台也没有说时为 null，不表示读得到。 */
  unreadable: RemoteUnreadableReason | null;
}

export type RemoteConversationKind = "direct" | "group";

/** encrypted 加密会话；restricted 保密或禁止读取；needs-app 要先把应用加进群；no-access 没有权限。 */
export type RemoteUnreadableReason = "encrypted" | "restricted" | "needs-app" | "no-access";

export interface RemoteMessageBatch {
  messages: readonly RemoteMessage[];
  gaps: ReadonlyArray<{ conversationId: string; reason: RemoteUnreadableReason }>;
}

export interface RemoteMessageRef {
  conversationId: string;
  messageId: string;
}

export type RemoteMessageNow =
  | { messageId: string; recalled: true }
  | { messageId: string; recalled: false; message: RemoteMessage };

export interface RemoteMessage {
  id: string;
  conversationId: string;
  /** 会话列表里还没有它时用来登记；平台没有给时为 null。 */
  conversationTitle: string | null;
  conversationKind: RemoteConversationKind;
  threadId: string | null;
  sender: { id: string; name: string | null; kind: "user" | "app" | "unknown" };
  mine: boolean;
  /** 单独 @ 了本人，或引用、回复了本人的消息。 */
  mentionsMe: boolean;
  /** 只有真的 @ 了本人才为 true：@所有人、引用和回复都不算；平台说不清时不给。 */
  mentionedDirectly?: boolean;
  mentionsAll: boolean;
  sentAt: number;
  /** 被编辑过时为编辑时间，否则等于 sentAt。 */
  updatedAt: number;
  kind: RemoteMessageKind;
  /** 转成纯文字的正文；图片、文件等写成“[图片]”“[文件] 名称”。 */
  text: string;
  quote: { messageId: string | null; senderName: string | null; text: string } | null;
  attachments: ReadonlyArray<{ name: string; sizeBytes: number | null }>;
  recalled: boolean;
  /** 本人在平台里读过了；平台不提供时为 null。 */
  read: boolean | null;
}

export type RemoteMessageKind =
  | "text"
  | "image"
  | "file"
  | "audio"
  | "card"
  | "system"
  | "encrypted"
  | "other";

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

/**
 * sent 平台确认发出了；accepted 平台收下了，还没有确认送达；unknown 不知道有没有发出，绝不能自动重发。
 */
export type RemoteSendResult =
  | { state: "sent"; messageId: string | null }
  | { state: "accepted"; receipt: string }
  | { state: "unknown" };

export interface MessagingAccountRef {
  connector: string;
  accountId: string;
}

/** 一个授权了消息的账号，不管现在能不能收。 */
export interface MessagingAccount extends MessagingAccountRef {
  /** 产品名称。手机读不到连接器的说明，由收件箱带过去。 */
  title?: ConnectorText;
  /** 同一个人在不同电脑上连接时相同的摘要；平台没有给出身份标识时为 null。 */
  identity: string | null;
  name: string | null;
  organization: string | null;
  signedIn: boolean;
  paused: boolean;
  receiving: "live" | "polling" | "stopped";
  checkedAt: number | null;
  issue: ConnectorIssue | null;
  /** null 表示没有授权发送。 */
  send: { notice: ConnectorText } | null;
  agents: boolean;
}

/** 收件箱记下的收取进度。电脑的钟和平台的可能差很多，所以两个时间各记各的。 */
export interface MessageProgress {
  /** 从头到尾读完整的最后时间，电脑的钟：给人看，也用来算停了多久。 */
  completeUntil: number;
  /** 读完整的部分里最后一条消息的时间，平台的钟：接着读从它开始。还没有读到过时为 null。 */
  lastMessageAt: number | null;
}

/**
 * 收件箱实现，由 connectors-service 调用。只有持有这个账号租约的进程会调用前四个；
 * 换人时可能短暂重叠，因此重复写入必须没有副作用。抛错表示没有存好，核心会从原来的进度重来。
 */
export interface MessageSink {
  /** 还没有读完过一段时为 null。 */
  progress(account: MessagingAccountRef): Promise<MessageProgress | null>;
  saveConversations(
    account: MessagingAccountRef,
    conversations: readonly RemoteConversation[],
  ): Promise<void>;
  saveMessages(account: MessagingAccountRef, batch: RemoteMessageBatch): Promise<void>;
  /**
   * 这一段读完整了，进度前移到 range.to；lastMessageAt 是里面最后一条消息的时间，没有消息时不给。
   * skippedFrom 不为 null 时，从它到 range.from 太久远，没有去读，要告诉用户。返回之后核心才会开始
   * 下一段。
   */
  completeRange(
    account: MessagingAccountRef,
    range: MessageRange,
    skippedFrom: number | null,
    lastMessageAt?: number,
  ): Promise<void>;
  /** 账号被移除：删除它的全部内容。每个进程都会调用，没有内容时什么都不做，不建数据库。 */
  removeAccount(account: MessagingAccountRef): Promise<void>;
  /** 账号的登录、授权或收取状态有变化。 */
  accountsChanged(): void;
}

/** connectors-service 提供给收件箱。失败抛 ConnectorError。 */
export interface ConnectorMessaging {
  /** 只能登记一次，要在连接器 start 之前。没有登记时不收消息。返回解除登记。 */
  attach(sink: MessageSink): () => void;
  accounts(): Promise<MessagingAccount[]>;
  /** 用户正在看收件箱：之后几分钟收得更勤，并尽快收一次。可以随便调用，自己会合并。 */
  watching(): void;
  history(
    account: MessagingAccountRef,
    input: RemoteHistoryInput,
    signal: AbortSignal,
  ): Promise<RemoteMessage[]>;
  refresh(
    account: MessagingAccountRef,
    messages: readonly RemoteMessageRef[],
    signal: AbortSignal,
  ): Promise<RemoteMessageNow[]>;
  /** 调用方先把“正在发送”落库。返回前会用 confirmSend 等一会儿送达结果。 */
  send(
    account: MessagingAccountRef,
    input: RemoteSendInput,
    signal: AbortSignal,
  ): Promise<RemoteSendResult>;
  searchAgents(
    account: MessagingAccountRef,
    query: string,
    signal: AbortSignal,
  ): Promise<{ items: RemoteAgent[]; more: boolean }>;
  askAgent(
    account: MessagingAccountRef,
    input: { agentId: string; text: string; idempotencyKey: string },
    signal: AbortSignal,
  ): Promise<RemoteSendResult>;
  agentReplies(
    account: MessagingAccountRef,
    input: { agentId: string; after: number },
    signal: AbortSignal,
  ): Promise<RemoteReply[]>;
}
