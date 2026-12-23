import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { isCompanySiteUrl, type CompanySite } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { CompanySiteLinks, CompanySiteOpenRequest } from "./contract.js";
import { openCompanySiteWindow, prepareCompanySiteWindow } from "./companySiteWindow.js";
import { CompanySiteLinksContext } from "./links.js";
import { useSavedCompanySites } from "./useSavedCompanySites.js";

/** 窄于这个宽度的屏幕放不下并排的窗口。 */
const MIN_SIDE_WINDOW_SCREEN_PX = 1000;

function isPhoneLikeScreen(): boolean {
  return (
    window.screen.availWidth < MIN_SIDE_WINDOW_SCREEN_PX ||
    window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * 公司网址的打开入口：桌面走右侧面板，网页版走并排小窗口，手机走新标签页。
 * openInPane 由能显示右侧面板的宿主提供；桌面上没有它（没有打开的工作区、当前页面不显示面板）或主进程太旧时用系统浏览器。
 */
export function CompanySitesProvider({
  isDesktop,
  isWebRemoteControl,
  openInPane,
  children,
}: {
  isDesktop: boolean;
  isWebRemoteControl: boolean;
  openInPane?: (request: CompanySiteOpenRequest) => void;
  children: ReactNode;
}) {
  const { intl } = useMcodeIntl();
  const platform = usePlatform();
  const { sites } = useSavedCompanySites();
  const canOpenInPane = isDesktop && Boolean(platform.clearCompanySites);
  const mayUseSideWindow = !isDesktop && !isWebRemoteControl;

  useEffect(() => {
    if (mayUseSideWindow) prepareCompanySiteWindow();
  }, [mayUseSideWindow]);

  const open = useCallback(
    (request: CompanySiteOpenRequest) => {
      if (canOpenInPane && openInPane) {
        openInPane(request);
        return;
      }
      if (!mayUseSideWindow || isPhoneLikeScreen()) {
        platform.openExternal(request.url);
        return;
      }
      if (openCompanySiteWindow(request.url)) return;
      platform.openExternal(request.url);
      toast(intl.formatMessage({ id: "companySites.windowBlocked" }), { variant: "warning" });
    },
    [canOpenInPane, intl, mayUseSideWindow, openInPane, platform],
  );

  const links = useMemo<CompanySiteLinks>(() => {
    const isCompanySite = (url: string) => isCompanySiteUrl(url, sites);
    return {
      sites,
      canManageSites: !isWebRemoteControl,
      isCompanySite,
      openLink: (url) => {
        if (!isCompanySite(url)) return false;
        open({ url });
        return true;
      },
      openSite: (site: CompanySite) => open({ url: site.url, siteId: site.id, title: site.name }),
    };
  }, [isWebRemoteControl, open, sites]);

  return (
    <CompanySiteLinksContext.Provider value={links}>{children}</CompanySiteLinksContext.Provider>
  );
}
