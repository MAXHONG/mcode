import { useState } from "react";
import {
  ExternalLinkIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { COMPANY_SITES_PARTITION } from "@mcode/shared";
import {
  TID_COMPANY_SITE_FAILURE,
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
import type { CompanySitePageChange, CompanySiteSidePaneTab } from "./contract.js";
import { CompanySiteToolbar } from "./CompanySiteToolbar.js";
import { useCompanySiteLinks } from "./links.js";
import { useCompanySiteGuest, type CompanySiteFailure } from "./useCompanySiteGuest.js";
import { usePopupPermissionPrompts } from "./usePopupPermissionPrompts.js";

const FAILURE_TITLE: Record<CompanySiteFailure["kind"], string> = {
  load: "companySites.failure.load",
  certificate: "companySites.failure.certificate",
  empty: "companySites.failure.empty",
  crashed: "companySites.failure.crashed",
};

/** 右侧面板里的公司网址页面。 */
export function CompanySiteView({
  tab,
  isVisible,
  onPageChange,
  onDownloadOnly,
  onReveal,
  onExpand,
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
  const { url, signingIn, failure } = guest.state;
  // 登录页的网址是一次性的，在系统浏览器里要从原来的网址重新登录。
  const openExternal = () =>
    platform.openExternal(signingIn || !url ? (tab.pageUrl ?? tab.initialUrl) : url);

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

function CompanySiteFailureState({
  failure,
  onRetry,
  onOpenExternal,
}: {
  failure: CompanySiteFailure;
  onRetry: () => void;
  onOpenExternal: () => void;
}) {
  const { intl } = useMcodeIntl();
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center bg-background px-6"
      data-testid={TID_COMPANY_SITE_FAILURE}
    >
      <div className="flex max-w-sm flex-col items-center gap-2 pb-10 text-center">
        <TriangleAlertIcon className="mb-2 size-6 text-warning" aria-hidden="true" />
        <h3 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: FAILURE_TITLE[failure.kind] })}
        </h3>
        {"detail" in failure && failure.detail ? (
          <p className="font-mono text-ui-sm break-all text-foreground-subtle">{failure.detail}</p>
        ) : null}
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="lg" onClick={onRetry}>
            <RefreshCwIcon />
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
          <Button type="button" variant="outline" size="lg" onClick={onOpenExternal}>
            <ExternalLinkIcon />
            {intl.formatMessage({ id: "companySites.openExternal" })}
          </Button>
        </div>
      </div>
    </div>
  );
}
