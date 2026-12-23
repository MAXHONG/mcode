import type { ConnectorIssue, ConnectorText } from "../connectors/contract.js";
import type { LibraryCitation } from "../library/index.js";

/**
 * inbox-shared 对外契约：收件箱的事项、消息、草稿、发送和设置类型。
 * 规则见 docs/inbox/2026-12-23-inbox-spec.md。
 */

export type InboxIssueCode =
  | "model-not-selected"
  | "model-unavailable"
  | "model-auth"
  | "model-failed"
  | "model-rate-limited"
  | "model-timeout"
  | "invalid-output"
  | "daily-limit"
  | "library-unavailable"
  // 草稿和确认；这时还没有发送
  | "draft-changed"
  | "new-messages"
  | "draft-has-blanks"
  | "text-empty"
  | "text-too-long"
  | "send-unavailable"
  /** 用户在设置里停用了这个账号，恢复使用后才能发送。 */
  | "account-paused"
  /** 上一个问题还没答完，或同一条正在发送。 */
  | "busy"
  /** 平台那边的问题；connector 里是连接器给的原因。 */
  | "connector"
  // 其他
  | "not-allowed-here"
  | "not-found"
  | "conflict"
  | "invalid-request"
  | "internal";

export interface InboxIssue {
  code: InboxIssueCode;
  /** code 为 connector 时必有，界面按它的 code 本地化。 */
  connector?: ConnectorIssue;
}

/** reply 需要回复；action 需要处理；info 知道就行；other 其他。 */
export type InboxCategory = "reply" | "action" | "info" | "other";

export type InboxItemStatus = "open" | "replied" | "done" | "snoozed" | "ignored";

export interface InboxConversationRef {
  id: string;
  accountId: string;
  connectorId: string;
  title: string;
  kind: "direct" | "group";
  /** 在平台里打开它的链接。 */
  url: string | null;
}

/** auto：单聊、@我、回复我的；followed：全部消息都处理并生成每日摘要；muted：不处理。 */
export type InboxConversationMode = "auto" | "followed" | "muted";

export interface InboxConversation extends InboxConversationRef {
  mode: InboxConversationMode;
  lastMessageAt: number | null;
  /** 读不到内容的原因；null 表示能读。 */
  unreadable: "encrypted" | "restricted" | "needs-app" | "no-access" | null;
}

export interface InboxMessage {
  id: string;
  senderName: string | null;
  mine: boolean;
  mentionsMe: boolean;
  sentAt: number;
  kind: "text" | "image" | "file" | "audio" | "card" | "system" | "encrypted" | "other";
  text: string;
  /** 正文超过显示上限，界面提示到平台里看全文。 */
  truncated: boolean;
  quote: { senderName: string | null; text: string } | null;
  attachments: Array<{ name: string; sizeBytes: number | null }>;
  edited: boolean;
  recalled: boolean;
  /** 从 Mcode 发出的：本人确认的，或固定自动回复；不是或不知道时为 null。 */
  sentHere: "confirmed" | "auto-reply" | null;
  /** 固定自动回复时，当时那条规则的名称。只在事项详情里有。 */
  autoReplyRule?: string;
}

export interface InboxTodo {
  text: string;
  /** YYYY-MM-DD；原话没有写期限时为 null。 */
  due: string | null;
  messageId: string | null;
}

export interface InboxItemSummary {
  id: string;
  conversation: InboxConversationRef;
  category: InboxCategory;
  /** 用户改过分类，整理时不再覆盖。 */
  categoryEdited: boolean;
  status: InboxItemStatus;
  snoozedUntil: number | null;
  unread: boolean;
  /** AI 写的一句话；没有整理时为 null，界面改用 preview。 */
  summary: string | null;
  /** 最近一条消息的发送人和开头；没有文字时是附件名，都没有时 text 为空，界面按 kind 和 recalled 说明原因。 */
  preview: {
    senderName: string | null;
    text: string;
    kind: InboxMessage["kind"];
    recalled: boolean;
  };
  todos: InboxTodo[];
  messageCount: number;
  lastMessageAt: number;
  /** waiting：等待整理；skipped：没有指定模型或到了每日上限，只按规则分类。 */
  triage: "waiting" | "done" | "failed" | "skipped";
  draft: "none" | "writing" | "ready" | "failed";
  send: InboxSend | null;
}

export interface InboxItem extends InboxItemSummary {
  /** 从早到晚；不只是这个事项里的，也包括之前的对话。 */
  messages: InboxMessage[];
  /** 还有更早的，用 before 往前翻；本机没有存的会到平台里读。 */
  hasEarlier: boolean;
  /** 从哪一条开始属于这个事项。 */
  firstMessageId: string;
  /** 事项里的消息新增、编辑或撤回时加 1；确认发送时原样带回来。 */
  contentRevision: number;
  draftDetail: InboxDraft | null;
  /** 现在能不能发送；能发送时给出确认框里要写的身份和说明。 */
  sending: { identity: string | null; notice: ConnectorText } | { unavailable: InboxIssue };
}

export interface InboxDraft {
  id: string;
  /** 每次保存加 1；发送时必须与当前一致。 */
  revision: number;
  text: string;
  writtenBy: "ai" | "user";
  status: "writing" | "ready" | "failed";
  issue: InboxIssue | null;
  /** 起草时给模型看过的全部公司资料；模型用了哪几份说不准，所以都列出来。 */
  citations: LibraryCitation[];
  /** 写完草稿之后对话有变化：又有新消息，或依据的消息被改了、撤回了。 */
  outdated: boolean;
  updatedAt: number;
}

export interface InboxSend {
  requestId: string;
  /** unknown：不知道有没有发出，不会自动重发，由用户核对后决定。 */
  status: "sending" | "sent" | "unknown" | "failed";
  text: string;
  startedAt: number;
  finishedAt: number | null;
  issue: InboxIssue | null;
}

/** 用户在确认框里看到的内容；任何一项变了都要重新确认。 */
export interface InboxSendInput {
  requestId: string;
  itemId: string;
  draftId: string;
  draftRevision: number;
  text: string;
  /** 确认框打开时最后一条消息的 id。 */
  lastMessageId: string;
  /** 确认框打开时事项的 contentRevision：对方改了或撤回了那句话，消息 id 不会变。 */
  contentRevision: number;
}

export interface InboxDigest {
  id: string;
  conversation: InboxConversationRef;
  /** 毫秒，左闭右开。 */
  from: number;
  to: number;
  kind: "daily" | "manual";
  status: "writing" | "ready" | "failed";
  issue: InboxIssue | null;
  /** 每一条都对应原消息，可以点开。 */
  points: Array<{ text: string; aboutMe: boolean; messageIds: string[] }>;
  todos: InboxTodo[];
  /** 要点和待办引用的原消息，从早到晚；已经过了保留期或被撤回删除的不在里面。 */
  sources?: InboxMessage[];
  messageCount: number;
  /** 有消息读不到或超过上限没有算进去。 */
  incomplete: boolean;
  createdAt: number;
}

export interface InboxModelRef {
  providerId: string;
  modelId: string;
}

export interface InboxSettings {
  /** null 表示没有指定，消息不发给任何模型。 */
  model: InboxModelRef | null;
  /** “需要回复”的事项自动起草。 */
  autoDraft: boolean;
  /** 起草时可以查公司资料；由资料库自己的模型去查。 */
  useLibrary: boolean;
  /** 每天给关注的群写摘要。 */
  dailyDigest: boolean;
  retentionDays: 7 | 30 | 90;
  dailyRequestLimit: number;
  /** 实验：向公司里的机器人、数字员工提问。 */
  agentChats: boolean;
}

/** 一个账号的收取情况。没读到的都在这里说明。 */
export interface InboxAccountState {
  accountId: string;
  connectorId: string;
  /** 产品名称。手机读不到连接器的说明，靠它显示“在钉钉里打开”；没有时界面用统称。 */
  connectorTitle?: ConnectorText;
  name: string | null;
  organization: string | null;
  receiving: "live" | "polling" | "stopped";
  /** 从头到尾读完整的最后时间。 */
  completeUntil: number | null;
  /** 停机太久、没有去读的时间段。 */
  skipped: Array<{ from: number; to: number }>;
  /** 读不到内容的会话数量。 */
  unreadable: number;
  issue: ConnectorIssue | null;
  /** 用户停用了这个账号：不收也不能发，已有的授权还在。 */
  paused: boolean;
  /** 现在能不能发送。停用时也是 false，要先看 paused，不能说成没有授权。 */
  canSend: boolean;
  /** 支持向机器人提问。 */
  agents: boolean;
}

export interface InboxOverview {
  /** 授权了消息的账号；为空时没有收件箱，界面不显示入口。 */
  accounts: InboxAccountState[];
  counts: {
    /** 侧栏数字：需要回复和需要处理、还没看过的。 */
    attention: number;
    reply: number;
    action: number;
    info: number;
    other: number;
    snoozed: number;
  };
  settings: InboxSettings;
  requestsToday: number;
  /** 正在整理的数量。 */
  processing: number;
}

export interface InboxListInput {
  view: "open" | "snoozed" | "finished";
  category?: InboxCategory;
  accountId?: string;
  query?: string;
  limit?: number;
  offset?: number;
}

export interface InboxListResult {
  items: InboxItemSummary[];
  total: number;
}

export type InboxItemEdit =
  | { itemId: string; kind: "category"; category: InboxCategory }
  | { itemId: string; kind: "status"; status: "open" | "done" | "ignored" }
  | { itemId: string; kind: "snooze"; until: number }
  | { itemId: string; kind: "seen" };

export type InboxDraftEdit =
  | { itemId: string; kind: "write"; instruction: string | null }
  | { itemId: string; kind: "save"; draftId: string | null; revision: number; text: string }
  | { itemId: string; kind: "discard"; draftId: string };

export interface InboxDigestInput {
  conversationId: string;
  from: number;
  to: number;
}
