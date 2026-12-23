/**
 * library-answers 标准调用示例：提问后读取这一轮的答案和出处。
 */
import type { ILibraryAnswerService } from "./contract.js";

export async function exampleAskAndRead(service: ILibraryAnswerService, question: string) {
  const { conversationId, turnId } = await service.ask({ conversationId: null, question });
  // 真实界面订阅 LIBRARY_ANSWERS_BROADCAST_CHANNEL，收到后再读取。
  const conversation = await service.getConversation(conversationId);
  const turn = conversation?.turns.find((item) => item.id === turnId);
  return turn?.citations.map((citation) => `${citation.title} ${citation.section ?? ""}`) ?? [];
}
