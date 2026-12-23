import {
  ServiceChannels,
  type LibraryAskInput,
  type LibraryAskResult,
  type LibraryConversation,
  type LibraryConversationSummary,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 问答进度或结果变化后广播；payload 只含 conversationId。 */
export const LIBRARY_ANSWERS_BROADCAST_CHANNEL = "state:library-answers";

/** 公司资料问答。失败统一抛 LibraryError，message 只含错误码。 */
export interface ILibraryAnswerService {
  /**
   * 保存问题并开始回答，保存后立即返回，不等回答完成。
   * 没有指定模型时抛 model-not-selected；同一个对话正在回答时抛 busy。
   */
  ask(input: LibraryAskInput): Promise<LibraryAskResult>;
  /** 停止回答，已查到的内容不保存。已经结束时不做任何事。 */
  cancelTurn(turnId: string): Promise<void>;
  /** 按最近更新排序。 */
  listConversations(): Promise<LibraryConversationSummary[]>;
  /** 不存在时返回 null。 */
  getConversation(id: string): Promise<LibraryConversation | null>;
  /** 删除对话及其全部问答；正在回答时先停止。 */
  removeConversation(id: string): Promise<void>;
}

export const ILibraryAnswerService = createServiceDescriptor<ILibraryAnswerService>(
  ServiceChannels.LibraryAnswers,
);
