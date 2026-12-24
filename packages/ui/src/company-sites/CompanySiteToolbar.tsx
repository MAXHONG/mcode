import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  TID_COMPANY_SITE_ADDRESS,
  TID_COMPANY_SITE_CHANGED,
  TID_COMPANY_SITE_HIDDEN_FROM_AI,
  TID_COMPANY_SITE_OPEN_EXTERNAL,
  TID_COMPANY_SITE_OPEN_WORKBENCH,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { PanelFullViewEnter } from "@/components/icons/windowIcons.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { describeCompanySiteUrl } from "./companySitePage.js";

export function CompanySiteToolbar({
  url,
  loading,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onReload,
  onOpenExternal,
  onOpenWorkbench,
  changedByAi,
}: {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onOpenExternal: () => void;
  onOpenWorkbench?: () => void;
  changedByAi: boolean;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const hiddenFromAiHint = text("companySites.hiddenFromAiHint");
  const changedHint = text("companySites.changedByAi");
  const { insecure, host, path } = describeCompanySiteUrl(url);
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 px-3">
      <PanelIconButton
        label={text("browser.back")}
        icon={ChevronLeftIcon}
        disabled={!canGoBack}
        onClick={onGoBack}
      />
      <PanelIconButton
        label={text("browser.forward")}
        icon={ChevronRightIcon}
        disabled={!canGoForward}
        onClick={onGoForward}
      />
      {/* 不自动刷新：用户可能正在网页里打字。 */}
      {changedByAi ? (
        <ControlHintTooltip title={changedHint}>
          <Button
            type="button"
            className="shrink-0"
            aria-label={changedHint}
            data-testid={TID_COMPANY_SITE_CHANGED}
            onClick={onReload}
          >
            <RefreshCwIcon className="size-4" aria-hidden="true" />
            <span className="hidden @min-[38rem]/company-site:inline">
              {text("companySites.reloadChanged")}
            </span>
          </Button>
        </ControlHintTooltip>
      ) : (
        <PanelIconButton
          label={text("browser.reload")}
          icon={RefreshCwIcon}
          iconClassName={loading ? "animate-spin" : undefined}
          onClick={onReload}
        />
      )}
      <span className="sr-only" role="status">
        {changedByAi ? changedHint : null}
      </span>
      {/* 只显示、不能输入：这里保存着公司登录，不当普通浏览器用。窄的时候先收起两边的字，域名要一直看得到。 */}
      <div
        className="flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-full border border-border bg-surface px-3 text-ui-base text-foreground"
        title={url}
        data-testid={TID_COMPANY_SITE_ADDRESS}
      >
        {insecure ? (
          <span className="shrink-0 text-warning">{text("companySites.insecure")}</span>
        ) : null}
        <span className="flex min-w-0">
          {/* 放不下时路径先让出位置，太窄时整段不显示。 */}
          <CompanySiteHost host={host} className="max-w-full shrink-0" />
          <span className="hidden min-w-0 truncate text-foreground-subtle @min-[30rem]/company-site:inline">
            {path}
          </span>
        </span>
      </div>
      <ControlHintTooltip title={hiddenFromAiHint}>
        <span
          role="note"
          tabIndex={0}
          aria-label={hiddenFromAiHint}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-tag px-1.5 text-ui-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={TID_COMPANY_SITE_HIDDEN_FROM_AI}
        >
          <EyeOffIcon className="size-3.5" aria-hidden="true" />
          <span className="hidden @min-[46rem]/company-site:inline">
            {text("companySites.hiddenFromAi")}
          </span>
        </span>
      </ControlHintTooltip>
      <PanelIconButton
        label={text("companySites.openExternal")}
        icon={ExternalLinkIcon}
        onClick={onOpenExternal}
        data-testid={TID_COMPANY_SITE_OPEN_EXTERNAL}
      />
      {onOpenWorkbench ? (
        <ControlHintTooltip title={text("companySites.openWorkbenchHint")} align="end">
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            aria-label={text("companySites.openWorkbench")}
            data-testid={TID_COMPANY_SITE_OPEN_WORKBENCH}
            onClick={onOpenWorkbench}
          >
            <PanelFullViewEnter className="size-4" aria-hidden="true" />
            <span className="hidden @min-[30rem]/company-site:inline">
              {text("companySites.openWorkbench")}
            </span>
          </Button>
        </ControlHintTooltip>
      ) : null}
    </div>
  );
}

/** 真正的域名在主机名末尾，放不下时从左边截断。 */
export function CompanySiteHost({ host, className }: { host: string; className?: string }) {
  return (
    <span className={cn("truncate [direction:rtl]", className)}>
      <bdi dir="ltr">{host}</bdi>
    </span>
  );
}
