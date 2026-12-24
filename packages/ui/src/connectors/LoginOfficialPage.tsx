import { useState } from "react";
import type { ConnectorDescriptor, ConnectorLoginStep } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN_ELSEWHERE,
  TID_CONNECTIONS_LOGIN_LARGER,
  TID_CONNECTIONS_LOGIN_PAGE,
  TID_CONNECTIONS_LOGIN_SWITCH,
} from "@mcode/shared/test-ids";
import { OfficialSignInPage, useCompanySitesSignOut } from "@/company-sites/index.js";
import { PanelFullViewEnter, PanelFullViewExit } from "@/components/icons/windowIcons.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { usePending } from "./connectionsController.js";
import { isOfficialLoginUrl } from "./connectorView.js";

const PAGE_SLOT = "login-official-page";

/** 登录窗口里直接显示的官方页面。和系统浏览器、二维码是同一个链接，哪边先完成都算。 */
export function LoginOfficialPage({
  connector,
  step,
  addsAccount,
  larger,
  onToggleLarger,
  onElsewhere,
}: {
  connector: ConnectorDescriptor;
  step: Extract<ConnectorLoginStep, { kind: "browser" | "scan" }>;
  /** 已经连接过账号，这次是再加一个：页面里可能还登录着原来的人。 */
  addsAccount: boolean;
  /** 页面占满窗口的高度，说明收成一行。 */
  larger: boolean;
  onToggleLarger: () => void;
  /** 改用原来的方式：系统浏览器，或手机扫 Mcode 显示的二维码。 */
  onElsewhere: () => void;
}) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  const confirm = useConfirmDialog();
  const signOutOfSites = useCompanySitesSignOut();
  const [switching, track] = usePending();
  const [visit, setVisit] = useState(0);
  const text = (id: string) => intl.formatMessage({ id: `connections.login.${id}` });
  const userCode = step.kind === "scan" ? step.userCode : null;
  const LargerIcon = larger ? PanelFullViewExit : PanelFullViewEnter;
  const openElsewhere = () => {
    if (step.kind === "browser") platform?.openExternal(step.url);
    onElsewhere();
  };
  const switchAccount = async () => {
    const confirmed = await confirm({
      title: text("page.switchTitle"),
      description: text("page.switchDescription"),
      confirmLabel: text("page.switch"),
    });
    // 从这一步的链接重新打开：停下的那一页可能已经带着原来的人。
    if (confirmed && (await signOutOfSites())) setVisit((current) => current + 1);
  };

  return (
    <div
      className="flex grow flex-col gap-2"
      data-slot={PAGE_SLOT}
      data-testid={TID_CONNECTIONS_LOGIN_PAGE}
    >
      {userCode ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-ui-sm text-foreground-subtle">
          {text("userCode")}
          <span className="break-all font-mono text-ui-lg font-medium text-foreground select-text">
            {userCode}
          </span>
        </p>
      ) : null}
      <OfficialSignInPage
        key={visit}
        url={step.url}
        isOfficialUrl={(url) => isOfficialLoginUrl(url, connector.loginHosts)}
        callbackUrl={step.kind === "browser" ? step.callbackUrl : undefined}
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              data-testid={TID_CONNECTIONS_LOGIN_ELSEWHERE}
              onClick={openElsewhere}
            >
              {text(step.kind === "browser" ? "page.openExternal" : "page.useScan")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              data-testid={TID_CONNECTIONS_LOGIN_LARGER}
              onClick={onToggleLarger}
            >
              <LargerIcon data-icon="inline-start" aria-hidden="true" />
              {text(larger ? "page.showNotes" : "page.larger")}
            </Button>
          </>
        }
      />
      <div className="flex items-end gap-x-3 text-ui-sm">
        <p className={cn("min-w-0 flex-1 text-foreground-subtle", larger && "truncate")}>
          {addsAccount ? (
            <span className="mr-1 text-foreground">{text("page.another")}</span>
          ) : null}
          {text("page.privacy")}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-ui-sm"
          disabled={switching}
          data-testid={TID_CONNECTIONS_LOGIN_SWITCH}
          onClick={() => void track(switchAccount)}
        >
          {text("page.switch")}
        </Button>
      </div>
    </div>
  );
}

/** 弹窗里正显示着官方页面。 */
export function showsOfficialPage(dialog: HTMLElement | null): boolean {
  return dialog?.querySelector(`[data-slot="${PAGE_SLOT}"]`) != null;
}
