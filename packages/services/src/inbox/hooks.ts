import type { InboxConversationMode, InboxSettings } from "@mcode/shared";
import type { MessagingAccountRef } from "#src/connectors/messages.js";
import type { InboxDb } from "./database.js";

/** 刚收到的一条消息，包括本人发的、和本人无关的。 */
export interface ArrivedMessage {
  id: string;
  /** 没有归进任何事项时为 null。 */
  itemId: string | null;
  conversationId: string;
  conversationKind: "direct" | "group";
  mode: InboxConversationMode;
  senderKind: "user" | "app" | "unknown";
  mine: boolean;
  /** 真的 @ 了本人；引用、回复本人的消息和 @ 所有人都不算。 */
  mentionedDirectly: boolean;
  sentAt: number;
  kind: string;
  text: string;
  recalled: boolean;
}

/** 整理和自动回复两部分从这里接进来；index.ts 装配。 */
export interface InboxHooks {
  /**
   * 事项要整理：有了新消息，或里面的消息被编辑、撤回。只有指定了模型、还没处理完的才会来。
   * 在写事务里调用，只能同步地排队，这样程序中断也不会漏掉。
   */
  itemChanged(db: InboxDb, itemId: string, now: number): void;
  /** 设置改了，同一个写事务里：清空或补上队列。 */
  settingsChanged(db: InboxDb, before: InboxSettings, after: InboxSettings, now: number): void;
  /** 设置改了，提交之后：模型被收回或换掉时，停下还在发的请求。 */
  settingsSaved(after: InboxSettings): void;
  /** 提交之后：队列里可能有新任务。会很频繁，要能随便调用。 */
  jobsQueued(): void;
  /** 提交之后，只在负责收取的进程里：这一批第一次收到的消息，从早到晚。 */
  messagesArrived(account: MessagingAccountRef, messages: readonly ArrivedMessage[]): void;
  /**
   * 提交之后，只在负责收取的进程里：一段时间读完整了。在这之前，本人的回复可能还在
   * 没读到的批次里。不等它做完就会接着收。
   */
  rangeCompleted(account: MessagingAccountRef): void;
  /** 有账号的登录、授权或收取状态变了，不一定是哪个。每个进程都会收到，正常时一分钟一次。 */
  accountsChanged(): void;
}
