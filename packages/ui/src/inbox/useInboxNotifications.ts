import { useEffect, useRef } from "react";
import type { IPlatformService } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useInboxEntry } from "./inboxOverviewStore.js";

/**
 * 需要处理的数量增加时弹系统通知，只写数量。打开应用时已有的不补发；
 * 每个窗口都会请求同一条，由桌面主进程合并。Web 和手机没有这个通道。
 */
export function useInboxNotifications({
  platform,
  enabled,
  onOpen,
}: {
  platform: Pick<IPlatformService, "showInboxNotification" | "onInboxNotificationClick"> | null;
  enabled: boolean;
  onOpen: () => void;
}): void {
  const { intl } = useMcodeIntl();
  const { state, unread } = useInboxEntry();
  const lastUnread = useRef<number | null>(null);

  useEffect(() => {
    const previous = lastUnread.current;
    // 没读到概况、没有账号时不留数，否则恢复之后会把已有的当成新来的。
    lastUnread.current = state === "shown" ? unread : null;
    if (!enabled || previous === null || unread <= previous || document.hasFocus()) return;
    platform
      ?.showInboxNotification?.({
        count: unread,
        title: intl.formatMessage({ id: "inbox.nav.title" }),
        body: intl.formatMessage({ id: "inbox.notification.body" }, { count: unread }),
      })
      .catch((error: unknown) => {
        logger.warn("[inbox] 通知没有弹出", {
          error: error instanceof Error ? error.name : typeof error,
        });
      });
  }, [enabled, intl, platform, state, unread]);

  useEffect(() => platform?.onInboxNotificationClick?.(onOpen), [onOpen, platform]);
}
