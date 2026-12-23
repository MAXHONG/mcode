import {
  ServiceChannels,
  type InboxConversation,
  type InboxConversationMode,
  type InboxDigest,
  type InboxDigestInput,
  type InboxDraftEdit,
  type InboxItem,
  type InboxItemEdit,
  type InboxListInput,
  type InboxListResult,
  type InboxOverview,
  type InboxSend,
  type InboxSendInput,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 事项、草稿、发送、问答或收取状态有变化时广播，只表示“请重新读取”，不带内容。手机也会收到。 */
export const INBOX_BROADCAST_CHANNEL = "state:inbox";

/**
 * 收件箱。收件箱自己的失败抛 InboxError，平台那边的抛 ConnectorError，message 都只含错误码。
 * 手机只能调用 mobileScope.ts 名单里的方法。
 */
export interface IInboxService {
  /** 设置也在这里读。没有授权消息的账号时 accounts 为空，其余是默认值；不建数据库。 */
  getOverview(): Promise<InboxOverview>;
  /** 读列表和事项同时表示用户正在看，会收得更勤。 */
  listItems(input: InboxListInput): Promise<InboxListResult>;
  /** before 是消息 id，用来读更早的；不存在时抛 not-found。 */
  getItem(input: { itemId: string; before?: string }): Promise<InboxItem>;
  editItem(input: InboxItemEdit): Promise<void>;

  /** 起草、重写、保存、删除草稿。起草立即返回，完成后广播。 */
  editDraft(input: InboxDraftEdit): Promise<InboxItem>;
  /** 用户在确认框点击后调用。同一个 requestId 重复调用返回已有状态，不会再发一次。 */
  confirmSend(input: InboxSendInput): Promise<InboxSend>;
  /** 状态不确定时，用户到平台里核对后告诉结果。 */
  resolveSend(input: { requestId: string; delivered: boolean }): Promise<InboxSend>;

  listConversations(input: {
    accountId?: string;
    query?: string;
    /** 只列关注的、不处理的，或读不到内容的。 */
    filter?: "followed" | "muted" | "unreadable";
    limit?: number;
    offset?: number;
  }): Promise<{ items: InboxConversation[]; total: number }>;
  editConversation(input: { conversationId: string; mode: InboxConversationMode }): Promise<void>;

  /** 立即返回，写完后广播。 */
  createDigest(input: InboxDigestInput): Promise<InboxDigest>;
  listDigests(input: { conversationId?: string; limit?: number }): Promise<InboxDigest[]>;
  removeDigest(input: { digestId: string }): Promise<void>;
}

export const IInboxService = createServiceDescriptor<IInboxService>(ServiceChannels.Inbox);
