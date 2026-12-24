import { ServiceChannels, type AssistantDocumentGroups, type AssistantPage } from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 工作台左边的文档列表，和网页对应哪篇文档。手机远控不提供。变化用同一个广播。 */
export interface IAssistantDocumentsService {
  /** query 是输入框里正在写的话；只在本机查，不发给模型和平台。 */
  listDocuments(input: { query: string }): Promise<AssistantDocumentGroups>;
  /**
   * 用户在工作台里打开了一篇已登记的文档。关掉“最近打开”、没有登记过，或没有连接过能改文档的账号时不记。
   */
  noteOpened(input: { libraryId: string }): Promise<void>;
  /** 关掉时同时清空已有的记录。 */
  setRecent(input: { enabled: boolean }): Promise<void>;
  /**
   * 网址对应哪篇文档，认不出来时说明原因，不猜，不抛平台错误。资料库里已经登记过的不联网；其余的要问
   * 平台，同一个网址 10 分钟内再问用上次的结果。
   * 返回 choose-account 之后带上用户选的 accountId 再调一次。用哪个账号按文档记住，send 也用它；只有一个账号
   * 能打开时同样记住。
   */
  resolvePage(input: { url: string; accountId?: string }): Promise<AssistantPage>;
}

export const IAssistantDocumentsService = createServiceDescriptor<IAssistantDocumentsService>(
  ServiceChannels.DocumentAssistantDocuments,
);
