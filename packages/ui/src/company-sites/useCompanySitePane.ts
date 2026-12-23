import { useCallback } from "react";
import { MAX_OPEN_COMPANY_SITE_TABS } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import {
  activateSidePaneTab,
  closeSidePaneTab,
  type WorkspaceSidePaneState,
} from "@/lib/workspaceSidePane.js";
import { logger } from "@/logger.js";
import { createCompanySiteTab, findCompanySiteTab, isCompanySiteTab } from "./companySiteTabs.js";
import type { CompanySiteOpenRequest, CompanySitePageChange } from "./contract.js";

type SidePaneUpdater = (current: WorkspaceSidePaneState | null) => WorkspaceSidePaneState | null;

/** 右侧面板里公司网址标签页的打开和更新；面板状态仍归 useAppPanels。 */
export function useCompanySitePane({
  readState,
  commitState,
  commitOpenedState,
  reveal,
}: {
  readState: () => WorkspaceSidePaneState | null;
  commitState: (updater: SidePaneUpdater) => void;
  commitOpenedState: (updater: SidePaneUpdater) => void;
  reveal: () => void;
}) {
  const { intl } = useMcodeIntl();

  const handleOpenCompanySite = useCallback(
    (request: CompanySiteOpenRequest) => {
      const state = readState();
      const tabs = (state?.tabs ?? []).filter(isCompanySiteTab);
      const existing = findCompanySiteTab(request, tabs);
      if (!existing && tabs.length >= MAX_OPEN_COMPANY_SITE_TABS) {
        logger.info("[company-sites] 打开的标签页到上限", { count: tabs.length });
        toast(
          intl.formatMessage(
            { id: "companySites.tooManyTabs" },
            { count: MAX_OPEN_COMPANY_SITE_TABS },
          ),
          { variant: "warning" },
        );
        return;
      }
      const tab = existing ?? createCompanySiteTab(request, state?.activeTabId);
      reveal();
      commitOpenedState((current) => activateSidePaneTab(current, tab));
      logger.info("[company-sites] 打开标签页", { tabId: tab.id, reused: Boolean(existing) });
    },
    [commitOpenedState, intl, readState, reveal],
  );

  const handleCompanySitePageChange = useCallback(
    (tabId: string, change: CompanySitePageChange) => {
      commitState((current) => {
        const tab = current?.tabs.find((item) => item.id === tabId);
        if (!current || !tab || !isCompanySiteTab(tab)) return current;
        const next = { ...tab, ...change };
        return { ...current, tabs: current.tabs.map((item) => (item === tab ? next : item)) };
      });
    },
    [commitState],
  );

  const handleCompanySiteDownloadOnly = useCallback(
    (tabId: string) => {
      commitState((current) => {
        const tab = current?.tabs.find((item) => item.id === tabId);
        if (!current || !tab || !isCompanySiteTab(tab)) return current;
        // 用户已经切到别的标签页时不动它。
        const opener =
          current.activeTabId === tabId
            ? current.tabs.find((item) => item.id === tab.openerTabId)
            : undefined;
        return closeSidePaneTab(opener ? { ...current, activeTabId: opener.id } : current, tabId);
      });
      toast(intl.formatMessage({ id: "fileActions.downloadStarted" }));
      logger.info("[company-sites] 只有下载，已关闭标签页", { tabId });
    },
    [commitState, intl],
  );

  return { handleOpenCompanySite, handleCompanySitePageChange, handleCompanySiteDownloadOnly };
}
