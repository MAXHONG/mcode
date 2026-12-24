import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react";
import {
  TID_COMPANY_SITE_ADDRESS,
  TID_COMPANY_SITE_CHANGED,
  TID_COMPANY_SITE_HIDDEN_FROM_AI,
  TID_COMPANY_SITE_OPEN_EXTERNAL,
  TID_COMPANY_SITE_OPEN_WORKBENCH,
  TID_COMPANY_SITE_READ,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { PanelFullViewEnter } from "@/components/icons/windowIcons.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { describeCompanySiteUrl } from "./companySitePage.js";
import type { CompanySiteWorkbenchEntry } from "./contract.js";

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
  canRead,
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
  onOpenWorkbench?: (entry: CompanySiteWorkbenchEntry) => void;
  /** 文档助手能从官方接口读这个网站的文档。 */
  canRead: boolean;
  changedByAi: boolean;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const hiddenFromAiHint = text(
    canRead ? "companySites.readsDocumentHint" : "companySites.hiddenFromAiHint",
  );
  const changedHint = text("companySites.changedByAi");
  const { insecure, host, path } = describeCompanySiteUrl(url);
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 px-2 @min-[30rem]/company-site:gap-2 @min-[30rem]/company-site:px-3">
      <PanelIconButton
        label={text("browser.back")}
        icon={ChevronLeftIcon}
        disabled={!canGoBack}
        onClick={onGoBack}
      />
      {/* 窄的时候，点了没有用的“前进”先让出位置。 */}
      <PanelIconButton
        label={text("browser.forward")}
        icon={ChevronRightIcon}
        disabled={!canGoForward}
        className={canGoForward ? undefined : "hidden @min-[30rem]/company-site:inline-flex"}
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
        className="flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-full border border-border bg-surface px-2 text-ui-base text-foreground @min-[30rem]/company-site:px-3"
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
          {/* 和“AI 阅读”并排写着像是自相矛盾，这时只留图标，两件事在提示里说清楚。 */}
          {canRead ? null : (
            <span className="hidden @min-[46rem]/company-site:inline">
              {text("companySites.hiddenFromAi")}
            </span>
          )}
        </span>
      </ControlHintTooltip>
      <PanelIconButton
        label={text("companySites.openExternal")}
        icon={ExternalLinkIcon}
        onClick={onOpenExternal}
        data-testid={TID_COMPANY_SITE_OPEN_EXTERNAL}
      />
      {onOpenWorkbench && canRead ? (
        <ControlHintTooltip title={text("companySites.readHint")} align="end">
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            aria-label={text("companySites.read")}
            data-testid={TID_COMPANY_SITE_READ}
            onClick={() => onOpenWorkbench("read")}
          >
            <SparklesIcon className="size-4" aria-hidden="true" />
            {/* 默认窗口里网页这一栏约 414 像素宽，这时字也要在：光一个图标看不出是干什么的。 */}
            <span className="hidden @min-[25rem]/company-site:inline">
              {text("companySites.read")}
            </span>
          </Button>
        </ControlHintTooltip>
      ) : null}
      {onOpenWorkbench ? (
        <PanelIconButton
          label={text("companySites.openWorkbench")}
          icon={PanelFullViewEnter}
          data-testid={TID_COMPANY_SITE_OPEN_WORKBENCH}
          onClick={() => onOpenWorkbench("edit")}
        />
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
