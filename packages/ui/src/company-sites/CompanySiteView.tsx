import { useState } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { COMPANY_SITES_PARTITION, isDocumentPlatformUrl } from "@mcode/shared";
import {
  TID_COMPANY_SITE_NARROW_HINT,
  TID_COMPANY_SITE_VIEW,
  TID_COMPANY_SITE_WEBVIEW,
} from "@mcode/shared/test-ids";
import { EmbeddedBrowserPermissionPrompts } from "@/browser-use/EmbeddedBrowserPermissionPrompts.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { useReportCompanySitePage } from "./companySitePages.js";
import type {
  CompanySitePageChange,
  CompanySiteSidePaneTab,
  CompanySiteWorkbenchEntry,
} from "./contract.js";
import { CompanySiteFailureState } from "./CompanySiteFailureState.js";
import { CompanySiteToolbar } from "./CompanySiteToolbar.js";
import { useCompanySiteLinks } from "./links.js";
import { useCompanySiteGuest } from "./useCompanySiteGuest.js";
import { usePopupPermissionPrompts } from "./usePopupPermissionPrompts.js";

/** 右侧面板里的公司网址页面。 */
export function CompanySiteView({
  tab,
  isVisible,
  onPageChange,
  onDownloadOnly,
  onReveal,
  onExpand,
  onOpenWorkbench,
  hasAssistant = false,
  changedByAi = false,
}: {
  tab: CompanySiteSidePaneTab;
  isVisible: boolean;
  onPageChange: (tabId: string, change: CompanySitePageChange) => void;
  /** 没有页面可看，只是一个下载：关掉标签页并提示。 */
  onDownloadOnly: (tabId: string) => void;
  /** 让用户看到这个标签页，面板收起时一起展开。 */
  onReveal: (tabId: string) => void;
  /** 把面板展开到能放下登录框；已经展开时不传。 */
  onExpand?: () => void;
  /** 进公司文档助手的工作台；没有文档助手或已经在里面时不传，两个按钮都不显示。 */
  onOpenWorkbench?: (entry: CompanySiteWorkbenchEntry) => void;
  /** 有文档助手，在不在工作台里都算。 */
  hasAssistant?: boolean;
  /** AI 改过正在显示的这一篇，网页还没有刷新。 */
  changedByAi?: boolean;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const platform = usePlatform();
  const links = useCompanySiteLinks();
  const [hintDismissed, setHintDismissed] = useState(false);
  const guest = useCompanySiteGuest({
    tab,
    platform,
    savedSites: links?.sites ?? [],
    onPageChange: (change) => onPageChange(tab.id, change),
    onDownloadOnly: () => onDownloadOnly(tab.id),
  });
  usePopupPermissionPrompts({
    platform,
    guestWebContentsId: guest.state.webContentsId,
    onReveal: () => onReveal(tab.id),
  });
  const { url, signingIn, loadedAt, failure } = guest.state;
  // 登录页的网址是一次性的：在系统浏览器里打开、登录好以后回来看，都从原来的网址开始。
  const shownUrl = signingIn || !url ? null : url;
  const wantedUrl = shownUrl ?? tab.pageUrl ?? tab.initialUrl;
  const openExternal = () => platform.openExternal(wantedUrl);
  useReportCompanySitePage(tab.id, { url: shownUrl, wantedUrl, signingIn, loadedAt }, () =>
    signingIn ? guest.open(wantedUrl) : guest.reload(),
  );

  return (
    <div
      className="@container/company-site relative flex h-full min-h-0 flex-col bg-background"
      data-testid={TID_COMPANY_SITE_VIEW}
      data-company-site-tab-id={tab.id}
    >
      <CompanySiteToolbar
        url={url || tab.initialUrl}
        loading={guest.state.loading}
        canGoBack={guest.state.canGoBack}
        canGoForward={guest.state.canGoForward}
        onGoBack={guest.goBack}
        onGoForward={guest.goForward}
        onReload={guest.reload}
        onOpenExternal={openExternal}
        onOpenWorkbench={onOpenWorkbench}
        canRead={hasAssistant && isDocumentPlatformUrl(url || tab.initialUrl)}
        changedByAi={changedByAi}
      />
      {signingIn && !failure && !hintDismissed ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 bg-warning-surface py-1.5 pr-2 pl-4 text-ui-sm text-warning-surface-foreground @min-[840px]/company-site:hidden"
          data-testid={TID_COMPANY_SITE_NARROW_HINT}
        >
          <span className="min-w-0 flex-1">{text("companySites.narrow.hint")}</span>
          {onExpand ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                // 展开以后已经是能放下的最大宽度，提示没有别的可做。
                setHintDismissed(true);
                onExpand();
              }}
            >
              {text("companySites.narrow.expand")}
            </Button>
          ) : null}
          <PanelIconButton
            label={text("common.close")}
            icon={XIcon}
            className="text-warning-surface-foreground"
            onClick={() => setHintDismissed(true)}
          />
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {isVisible ? (
          <EmbeddedBrowserPermissionPrompts guestWebContentsId={guest.state.webContentsId} />
        ) : null}
        {failure ? (
          <CompanySiteFailureState
            failure={failure}
            onRetry={guest.retry}
            onOpenExternal={openExternal}
          />
        ) : !url ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background">
            <LoaderCircleIcon
              className="size-6 animate-spin text-foreground-subtlest"
              aria-label={text("common.loading")}
            />
          </div>
        ) : null}
        <webview
          key={guest.generation}
          ref={guest.webviewRef}
          data-testid={TID_COMPANY_SITE_WEBVIEW}
          // 属性要在插入节点前就写好，否则弹窗登录会被内核直接拦掉。
          allowpopups={"" as unknown as boolean}
          src="about:blank"
          partition={COMPANY_SITES_PARTITION}
          className={cn("h-full w-full", failure ? "hidden" : "inline-flex", !url && "invisible")}
          style={{ backgroundColor: "#fff" }}
        />
      </div>
    </div>
  );
}
