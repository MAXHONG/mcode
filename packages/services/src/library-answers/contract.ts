import {
  ServiceChannels,
  type LibraryAskInput,
  type LibraryAskResult,
  type LibraryCitation,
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

/**
 * 收件箱起草回复时查公司资料：和问答走同一套查找、核对和模型授权，但不保存成对话。
 * 只在进程内使用，不注册给界面。没有指定模型时抛 model-not-selected。
 */
export interface LibraryLookup {
  lookup(input: { question: string; signal: AbortSignal }): Promise<LibraryLookupResult>;
}

export interface LibraryLookupResult {
  /** 带 [1] 这样的编号，编号对应 citations 的 index。 */
  text: string;
  citations: LibraryCitation[];
  /** 资料里没有找到能回答的内容。 */
  empty: boolean;
}
