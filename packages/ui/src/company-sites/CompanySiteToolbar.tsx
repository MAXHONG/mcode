import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  TID_COMPANY_SITE_ADDRESS,
  TID_COMPANY_SITE_HIDDEN_FROM_AI,
  TID_COMPANY_SITE_OPEN_EXTERNAL,
} from "@mcode/shared/test-ids";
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
}: {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onOpenExternal: () => void;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const hiddenFromAi = text("companySites.hiddenFromAi");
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
      <PanelIconButton
        label={text("browser.reload")}
        icon={RefreshCwIcon}
        iconClassName={loading ? "animate-spin" : undefined}
        onClick={onReload}
      />
      {/* 只显示、不能输入：这里保存着公司登录，不当普通浏览器用。 */}
      <div
        className="flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-full border border-border bg-surface px-3 text-ui-base text-foreground"
        title={url}
        data-testid={TID_COMPANY_SITE_ADDRESS}
      >
        {insecure ? (
          <span className="shrink-0 text-warning">{text("companySites.insecure")}</span>
        ) : null}
        <span className="flex min-w-0">
          {/* 真正的域名在主机名末尾，放不下时从左边截断；路径先让出位置。 */}
          <span className="max-w-full shrink-0 truncate [direction:rtl]">
            <bdi dir="ltr">{host}</bdi>
          </span>
          <span className="min-w-0 truncate text-foreground-subtle">{path}</span>
        </span>
      </div>
      <ControlHintTooltip title={hiddenFromAi}>
        <span
          role="note"
          tabIndex={0}
          aria-label={hiddenFromAi}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-tag px-1.5 text-ui-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={TID_COMPANY_SITE_HIDDEN_FROM_AI}
        >
          <EyeOffIcon className="size-3.5" aria-hidden="true" />
          <span className="hidden @min-[24rem]/company-site:inline">{hiddenFromAi}</span>
        </span>
      </ControlHintTooltip>
      <PanelIconButton
        label={text("companySites.openExternal")}
        icon={ExternalLinkIcon}
        onClick={onOpenExternal}
        data-testid={TID_COMPANY_SITE_OPEN_EXTERNAL}
      />
    </div>
  );
}
