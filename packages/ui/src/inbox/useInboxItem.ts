import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INBOX_BROADCAST_CHANNEL, type IInboxService } from "@mcode/services";
import type { InboxItem, InboxMessage } from "@mcode/shared";
import { useServiceQuery } from "@/panel-kit/index.js";
import { reportInboxFailure, useInboxErrorToast } from "./inboxErrors.js";
import { useInboxServices } from "./useInboxServices.js";

/** 一个事项的全部内容，以及往前翻出来的更早的对话。调用方按事项 id 设 key。 */
export function useInboxItem(service: IInboxService, itemId: string, active: boolean) {
  const { broadcast } = useInboxServices();
  const load = useMemo(() => () => service.getItem({ itemId }), [itemId, service]);
  const query = useServiceQuery<InboxItem, ReturnType<typeof reportInboxFailure>>(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active,
    report: (error) => reportInboxFailure("item", error),
  });
  const earlier = useEarlierMessages(service, query.data);
  useMarkSeen(service, query.data, active);
  return { ...query, ...earlier };
}

function useEarlierMessages(service: IInboxService, item: InboxItem | null) {
  const showError = useInboxErrorToast();
  const [older, setOlder] = useState<InboxMessage[]>([]);
  const [olderHasMore, setOlderHasMore] = useState(true);
  const [loadingEarlier, setLoading] = useState(false);

  // 收到新消息后服务给的窗口会往后移，已经翻出来的旧消息按 id 合并，不重复。
  const messages = useMemo(() => {
    const recent = item?.messages ?? [];
    const known = new Set(recent.map((message) => message.id));
    return [...older.filter((message) => !known.has(message.id)), ...recent];
  }, [item, older]);
  const hasEarlier = older.length > 0 ? olderHasMore : (item?.hasEarlier ?? false);
  const itemId = item?.id;
  const before = messages[0]?.id;

  const pending = useRef<Promise<boolean> | null>(null);
  const loadEarlier = useCallback((): Promise<boolean> => {
    if (!itemId || !before) return Promise.resolve(false);
    const load = async () => {
      setLoading(true);
      try {
        const page = await service.getItem({ itemId, before });
        setOlder((previous) => {
          const known = new Set(previous.map((message) => message.id));
          return [...page.messages.filter((message) => !known.has(message.id)), ...previous];
        });
        setOlderHasMore(page.hasEarlier);
        return true;
      } catch (error) {
        showError("item-earlier", error);
        return false;
      } finally {
        pending.current = null;
        setLoading(false);
      }
    };
    // 正在读时又要读的是同一页。
    return (pending.current ??= load());
  }, [before, itemId, service, showError]);

  return { messages, hasEarlier, loadingEarlier, loadEarlier };
}

/** 窗口在前台、用户真的看着时才算看过。 */
function useMarkSeen(service: IInboxService, item: InboxItem | null, active: boolean) {
  const unreadId = active && item?.unread ? item.id : null;
  const lastMessageAt = item?.lastMessageAt;
  useEffect(() => {
    if (!unreadId) return;
    let done = false;
    const mark = () => {
      if (done || document.visibilityState !== "visible" || !document.hasFocus()) return;
      done = true;
      service.editItem({ itemId: unreadId, kind: "seen" }).catch((error: unknown) => {
        // 没标上只是数字晚一点变，下次回到窗口再试，不打扰用户。
        reportInboxFailure("seen", error);
        done = false;
      });
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [lastMessageAt, service, unreadId]);
}
