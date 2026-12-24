import { useCallback, useEffect, useRef } from "react";
import type { ConnectorLogin, IPlatformService } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useConnectorsOverviewStore } from "./connectorsOverviewStore.js";
import { useConnectorText } from "./connectorText.js";
import { isLoginOngoing } from "./connectorView.js";

/** 沿用任务通知的通道，靠这个编号认出是连接的，不会和真的任务编号相同。 */
const NOTIFICATION_ID = "connector-sign-in";

/**
 * 登录有了结果、用户还在浏览器里时，弹系统通知请他回来，不抢焦点。应用在不在前台由主进程判断，几个窗口
 * 同时请求也由它合并。只认亲眼看着做完的：打开应用时已经有结果的不补发。文字里没有人名和组织。
 */
export function useConnectorLoginReminder({
  platform,
  enabled,
}: {
  platform: Pick<IPlatformService, "showTaskNotification"> | null;
  enabled: boolean;
}): void {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const store = useConnectorsOverviewStore();
  const ongoing = useRef<ReadonlySet<string>>(new Set());

  const remind = useCallback(
    (login: ConnectorLogin, product: string) => {
      const status = login.step.kind === "succeeded" ? "completed" : "failed";
      try {
        platform?.showTaskNotification({
          taskId: NOTIFICATION_ID,
          status,
          title: intl.formatMessage({ id: `connections.reminder.${status}` }, { name: product }),
          body: intl.formatMessage({ id: `connections.reminder.${status}Body` }),
        });
      } catch (error) {
        logger.warn("[connectors] 通知没有弹出", {
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    },
    [intl, platform],
  );

  useEffect(() => {
    if (!store || !enabled || !platform) return;
    const check = () => {
      const { overview } = store.getState();
      if (!overview) return;
      const watched = ongoing.current;
      ongoing.current = new Set(overview.logins.filter(isLoginOngoing).map(({ id }) => id));
      for (const login of overview.logins) {
        const connector = overview.connectors.find(({ id }) => id === login.connectorId);
        if (watched.has(login.id) && !isLoginOngoing(login) && connector)
          remind(login, text(connector.title));
      }
    };
    check();
    return store.subscribe(check);
  }, [enabled, platform, remind, store, text]);
}
