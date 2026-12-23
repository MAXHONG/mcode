import type { InboxSend } from "@mcode/shared";
import type { IInboxService } from "./contract.js";

/**
 * 示例：把用户在确认框里看到的内容原样交回去。requestId 在打开确认框时生成一次，
 * 网络断开后用同一个值再调用，不会多发一遍。
 */
export async function sendReviewedDraft(
  service: IInboxService,
  itemId: string,
  requestId: string,
): Promise<InboxSend | null> {
  const { draftDetail: draft, messages, contentRevision } = await service.getItem({ itemId });
  const lastMessage = messages.at(-1);
  if (!draft || !lastMessage) return null;
  return service.confirmSend({
    requestId,
    itemId,
    draftId: draft.id,
    draftRevision: draft.revision,
    text: draft.text,
    lastMessageId: lastMessage.id,
    contentRevision,
  });
}
