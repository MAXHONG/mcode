import { useEffect, useState } from "react";
import { ChevronLeftIcon, RefreshCwIcon } from "lucide-react";
import { COMPANY_SITES_PARTITION } from "@mcode/shared";
import {
  TID_OFFICIAL_SIGN_IN_AWAY,
  TID_OFFICIAL_SIGN_IN_HOST,
  TID_OFFICIAL_SIGN_IN_WEBVIEW,
} from "@mcode/shared/test-ids";
import { EmbeddedBrowserPermissionPrompts } from "@/browser-use/EmbeddedBrowserPermissionPrompts.js";
import { cn } from "@/components/lib/utils.js";
import { Spinner } from "@/components/ui/spinner.js";
import { useOptionalPlatform, usePlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { CompanySiteFailureState } from "./CompanySiteFailureState.js";
import { describeCompanySiteUrl, isSameAddress } from "./companySitePage.js";
import { CompanySiteHost } from "./CompanySiteToolbar.js";
import type { OfficialSignInPageProps } from "./contract.js";
import { useCompanySiteGuest, type CompanySiteFailure } from "./useCompanySiteGuest.js";
import { usePopupPermissionPrompts } from "./usePopupPermissionPrompts.js";

/** 有的登录会经过别的网站再跳回来，等一会儿再提醒，免得闪一下。 */
const AWAY_NOTICE_MS = 1_000;
const ignore = () => {};

/** 意外停止和网络无关，标题和“重试”就够了。 */
const FAILURE_HINT: Record<CompanySiteFailure["kind"], string | null> = {
  load: "signIn.failureHint",
  certificate: "signIn.failureHint",
  empty: "signIn.failureHint",
  crashed: null,
  closed: "signIn.closedHint",
};

/** 主进程支持公司网址分区时才能在 Mcode 里显示官方登录页；网页版和手机远控都是 false。 */
export function useOfficialSignInAvailable(): boolean {
  return Boolean(useOptionalPlatform()?.clearCompanySites);
}

/** 连接账号时，登录窗口里的官方登录页。 */
export function OfficialSignInPage(props: OfficialSignInPageProps) {
  // 重试也从这一步的链接重新开始：停下的那一页带着一次性参数，接着打开多半还是不行。
  const [attempt, setAttempt] = useState(0);
  return (
    <SignInGuest
      key={`${attempt} ${props.url}`}
      {...props}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}

function SignInGuest({
  url,
  isOfficialUrl,
  callbackUrl,
  actions,
  onRetry,
}: OfficialSignInPageProps & { onRetry: () => void }) {
  const { intl } = useMcodeIntl();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `companySites.${id}` }, values);
  const platform = usePlatform();
  const guest = useCompanySiteGuest({
    tab: { id: "official-sign-in", initialUrl: url },
    platform,
    savedSites: [],
    onPageChange: ignore,
    onDownloadOnly: ignore,
    signIn: true,
  });
  const { url: pageUrl, loading, failure, webContentsId } = guest.state;
  usePopupPermissionPrompts({ platform, guestWebContentsId: webContentsId, onReveal: ignore });

  const { host, insecure } = describeCompanySiteUrl(pageUrl || url);
  // 这个地址带着一次性授权码，也不是用户要认的网站。
  const returned = callbackUrl !== undefined && isSameAddress(pageUrl, callbackUrl);
  const failureHint = failure && FAILURE_HINT[failure.kind];
  const away = useStaysTrue(pageUrl !== "" && !returned && !failure && !isOfficialUrl(pageUrl));

  return (
    <div className="flex grow flex-col overflow-hidden rounded-xl border border-border bg-background">
      {/* 每跳一次就会变，不让读屏软件反复念；停在别的网站时下面会说。 */}
      <div
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border p-1"
        aria-live="off"
      >
        <PanelIconButton
          label={intl.formatMessage({ id: "browser.back" })}
          icon={ChevronLeftIcon}
          disabled={!guest.state.canGoBack}
          onClick={guest.goBack}
        />
        <PanelIconButton
          label={intl.formatMessage({ id: "browser.reload" })}
          icon={RefreshCwIcon}
          iconClassName={loading ? "animate-spin" : undefined}
          onClick={failure ? onRetry : guest.reload}
        />
        <div
          className="flex min-w-40 flex-1 items-center gap-2 px-1 text-ui-base text-foreground"
          data-testid={TID_OFFICIAL_SIGN_IN_HOST}
        >
          {returned ? (
            text("signIn.returned")
          ) : (
            <>
              {insecure ? <span className="shrink-0 text-warning">{text("insecure")}</span> : null}
              <CompanySiteHost host={host} className="min-w-0" />
            </>
          )}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1">{actions}</div>
      </div>
      {away ? (
        <p
          role="status"
          className="shrink-0 bg-warning-surface px-3 py-1.5 text-ui-sm break-words text-warning-surface-foreground"
          data-testid={TID_OFFICIAL_SIGN_IN_AWAY}
        >
          {text("signIn.away", { host })}
        </p>
      ) : null}
      <div className="relative min-h-80 grow overflow-hidden">
        <EmbeddedBrowserPermissionPrompts guestWebContentsId={webContentsId} />
        {failure ? (
          <CompanySiteFailureState
            failure={failure}
            hint={failureHint ? text(failureHint) : undefined}
            onRetry={onRetry}
          />
        ) : !pageUrl ? (
          <div
            role="status"
            className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background text-ui-base text-foreground-subtle"
          >
            <Spinner aria-hidden="true" role={undefined} />
            {text("signIn.loading")}
          </div>
        ) : null}
        <webview
          ref={guest.webviewRef}
          // 里面的网页在内核自己的框架里，没有名字；读屏软件靠这一层说明它是什么。
          role="group"
          aria-label={text("signIn.page")}
          data-testid={TID_OFFICIAL_SIGN_IN_WEBVIEW}
          // 属性要在插入节点前就写好，否则弹窗登录会被内核直接拦掉。
          allowpopups={"" as unknown as boolean}
          src="about:blank"
          partition={COMPANY_SITES_PARTITION}
          className={cn(
            "absolute inset-0 size-full",
            failure ? "hidden" : "inline-flex",
            !pageUrl && "invisible",
          )}
          style={{ backgroundColor: "#fff" }}
        />
      </div>
    </div>
  );
}

/** 一直成立了一会儿才算。不看页面有没有加载完：那由网页决定，它可以一直不加载完，提醒就永远不出现。 */
function useStaysTrue(value: boolean): boolean {
  const [stayed, setStayed] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setStayed(true), AWAY_NOTICE_MS);
    return () => {
      clearTimeout(timer);
      setStayed(false);
    };
  }, [value]);
  return value && stayed;
}
