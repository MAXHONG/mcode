import { useCallback, useEffect } from "react";
import type { IPlatformService } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import type { AssistantReminder } from "@/document-workbench/contract.js";
import { useAssistantReminders } from "@/document-workbench/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** 系统通知沿用任务通知的通道，靠这个编号认出是文档助手的，不会和真的任务编号相同。 */
const NOTIFICATION_ID = "document-assistant";
const TOAST_DURATION_MS = 8_000;

/**
 * 文档助手等用户决定、做完了各提醒一次，只写数量。应用不在前台时弹系统通知，由主进程判断：焦点在网页里时，
 * 窗口自己分不清用户是不是走开了。应用在前台、又看不到文档助手时，在应用里提示。
 * 不画东西，做成组件是为了没有文档助手时整个不挂。
 */
export function AssistantNotifications({
  platform,
  notificationEnabled,
  isAssistantShown,
  onOpen,
}: {
  platform: Pick<IPlatformService, "showTaskNotification" | "onTaskNotificationClick">;
  notificationEnabled: boolean;
  isAssistantShown: boolean;
  onOpen: () => void;
}): null {
  const { intl, locale } = useMcodeIntl();

  const remind = ({ kind, count }: AssistantReminder) => {
    const body = intl.formatMessage(
      { id: `sidePane.workbench.reminder.${kind}${count === 1 ? ".one" : ""}` },
      { count: new Intl.NumberFormat(locale).format(count) },
    );
    if (notificationEnabled) {
      try {
        platform.showTaskNotification({
          taskId: NOTIFICATION_ID,
          status: kind === "decision" ? "elicitation_request" : "completed",
          title: intl.formatMessage({ id: "documentAssistant.title" }),
          body,
        });
      } catch (error) {
        logger.warn("[document-workbench] 通知没有弹出", {
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    if (isAssistantShown) return;
    toast(body, {
      variant: "info",
      durationMs: TOAST_DURATION_MS,
      dedupeKey: NOTIFICATION_ID,
      actionLabel: intl.formatMessage({ id: "sidePane.workbench.reminder.open" }),
      onAction: onOpen,
    });
  };
  // 工作台开着、但用户切到了别的应用时也要提醒，所以这里不说“开着”，由上面决定怎么提醒。
  useAssistantReminders({ workbenchOpen: false, remind });

  const handleClick = useCallback(
    (taskId: string) => {
      if (taskId === NOTIFICATION_ID) onOpen();
    },
    [onOpen],
  );
  useEffect(() => platform.onTaskNotificationClick(handleClick), [handleClick, platform]);
  return null;
}
