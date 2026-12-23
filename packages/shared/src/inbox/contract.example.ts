import type { InboxItem, InboxSendInput } from "./contract.js";
import { hasBlanks } from "./index.js";

/** 示例：确认框打开时把用户看到的内容固定下来；草稿里还有没填的地方时不能发送。 */
export function exampleSendInput(item: InboxItem, requestId: string): InboxSendInput | null {
  const draft = item.draftDetail;
  const last = item.messages.at(-1);
  if (!draft || !last || hasBlanks(draft.text)) return null;
  return {
    requestId,
    itemId: item.id,
    draftId: draft.id,
    draftRevision: draft.revision,
    text: draft.text,
    lastMessageId: last.id,
    contentRevision: item.contentRevision,
  };
}
