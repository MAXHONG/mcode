import { useCallback, useEffect } from "react";
import type { InboxItem, InboxMessage } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import type { StoredDraft } from "./draftSession.js";
import { useInboxPage } from "./inboxContext.js";
import { useConnectorText, useInboxText } from "./inboxText.js";
import { useConfirmedSend } from "./useConfirmedSend.js";
import { storedDraft } from "./useInboxDraft.js";

/** 确认框里显示的全部内容，发出去的就是这一份。 */
export interface ReplyContent {
  draftId: string;
  revision: number;
  text: string;
  lastMessageId: string;
  contentRevision: number;
  identity: string | null;
  notice: string;
  /** 显示这份内容时的对话。 */
  seen: readonly InboxMessage[];
  /** 打开之后又有变化的消息，写在确认框里。 */
  changes: InboxMessage[];
}

/** 上次显示之后新来的（包括本人在别处回的）、改过的和撤回的。 */
function changedSince(
  seen: readonly InboxMessage[],
  messages: readonly InboxMessage[],
): InboxMessage[] {
  const known = new Map(seen.map((message) => [message.id, message]));
  const lastSeenAt = seen.at(-1)?.sentAt ?? 0;
  return messages.filter((message) => {
    const before = known.get(message.id);
    // 往前补的旧对话不算。
    if (!before) return message.sentAt >= lastSeenAt;
    return before.text !== message.text || before.recalled !== message.recalled;
  });
}

/** 一条回复的发送。确认框开着时草稿变了、对话变了，都换成最新的让用户再看一遍。 */
export function useReplySend(
  item: InboxItem,
  { onItem, refresh }: { onItem: (item: InboxItem) => void; refresh: () => Promise<void> },
) {
  const { service } = useInboxPage();
  const text = useInboxText();
  const connectorText = useConnectorText();
  const itemId = item.id;

  /** 现在不能发时返回 null。 */
  const contentOf = useCallback(
    (from: InboxItem, draft: StoredDraft, previous: ReplyContent | null): ReplyContent | null => {
      const last = from.messages.at(-1);
      if ("unavailable" in from.sending || !draft.draftId || !last) return null;
      const changes = previous ? changedSince(previous.seen, from.messages) : [];
      const changedIds = new Set(changes.map((message) => message.id));
      return {
        draftId: draft.draftId,
        revision: draft.revision,
        text: draft.text,
        lastMessageId: last.id,
        contentRevision: from.contentRevision,
        identity: from.sending.identity,
        notice: connectorText(from.sending.notice),
        seen: from.messages,
        changes: [
          ...(previous?.changes ?? []).filter((message) => !changedIds.has(message.id)),
          ...changes,
        ],
      };
    },
    [connectorText],
  );

  const send = useConfirmedSend<ReplyContent>({
    submit: (requestId, content) =>
      service.confirmSend({
        requestId,
        itemId,
        draftId: content.draftId,
        draftRevision: content.revision,
        text: content.text,
        lastMessageId: content.lastMessageId,
        contentRevision: content.contentRevision,
      }),
    lookup: async (requestId) => {
      const current = await service.getItem({ itemId });
      return current.send?.requestId === requestId ? current.send : null;
    },
    reload: async (content) => {
      const latest = await service.getItem({ itemId });
      onItem(latest);
      const writing = latest.draftDetail?.status === "writing";
      const next = writing ? null : contentOf(latest, storedDraft(latest), content);
      // 草稿已经在别处发出、删掉或正在重写，确认框关掉，剩下的写在回复框里。
      if (!next) toast(text("issue.draft-changed"), { variant: "warning" });
      return next;
    },
    onSettled: (status) => {
      if (status === "sent") toast(text("send.sent"), { variant: "success" });
      void refresh();
    },
  });

  // 别处改了草稿、对话有了变化：不等服务拒绝，先换上新内容。
  const { request, replace, close } = send;
  const detail = item.draftDetail;
  const shown = request?.phase === "ready" ? request.content : null;
  useEffect(() => {
    if (!shown) return;
    // 读到的可能比刚保存的旧，只认更新的。
    const newer =
      detail && (detail.id !== shown.draftId || detail.revision > shown.revision) ? detail : null;
    // 群里和这件事无关的聊天不算，否则热闹的群永远确认不完；有没有关系由服务记在 contentRevision 里。
    const talked =
      item.contentRevision > shown.contentRevision ||
      changedSince(shown.seen, item.messages).some((message) => message.mine);
    if (!newer && !talked) return;
    const draft = newer
      ? { draftId: newer.id, revision: newer.revision, text: newer.text }
      : { draftId: shown.draftId, revision: shown.revision, text: shown.text };
    const next = contentOf(item, draft, shown);
    if (next) replace(next);
    else close();
  }, [close, contentOf, detail, item, replace, shown]);

  return {
    send,
    /** 现在不能发时什么都不做，说明已经写在输入框旁边。 */
    open: (draft: StoredDraft) => {
      const content = contentOf(item, draft, null);
      if (content) send.open(content);
    },
  };
}
