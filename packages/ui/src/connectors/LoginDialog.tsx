import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeftIcon, CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import type { ConnectorDescriptor, ConnectorLogin } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN,
  TID_CONNECTIONS_LOGIN_CANCEL,
  TID_CONNECTIONS_LOGIN_IN_APP,
  TID_CONNECTIONS_LOGIN_RETRY,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import { loginOutcome, type LoginOutcome } from "./connectorGrants.js";
import { canRetryLogin, isLoginOngoing, isOfficialLoginUrl } from "./connectorView.js";
import { DialogScroll } from "./DialogScroll.js";
import { IssueText } from "./IssueText.js";
import { LoginBrowserStep } from "./LoginBrowserStep.js";
import { LoginConfirmStep } from "./LoginConfirmStep.js";
import { LoginFormStep } from "./LoginFormStep.js";
import { LoginCountdown } from "./LoginLink.js";
import { LoginOfficialPage } from "./LoginOfficialPage.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { LoginScanStep } from "./LoginScanStep.js";
import { OpenInboxButton } from "./OpenInboxButton.js";
import { useSignsInInApp } from "./useSignsInInApp.js";
import { WaitingText } from "./WaitingText.js";

/**
 * 窗口矮到放不下完整的说明和二维码。笔记本的 1366×768、缩放到 150% 的 1080p 都在里面，
 * 1200×800 的默认窗口不在。
 */
const SHORT_WINDOW = "(max-height: 48rem)";

/** 一次登录当前要做的事。步骤由服务推进，这里只显示，关掉窗口登录照常继续。 */
export function LoginDialog({
  connector,
  initialLogin,
}: {
  connector: ConnectorDescriptor;
  initialLogin: ConnectorLogin;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { overview, close } = useConnections();
  const current = overview.logins.find((login) => login.id === initialLogin.id);
  const login = current ?? initialLogin;
  // 连接另一个账号，登录的却还是原来的人时，服务会并进原来的账号，要说清楚没有增加。
  const [before] = useState(() =>
    isLoginOngoing(initialLogin) && initialLogin.accountId === null
      ? overview.accounts.filter((account) => account.connectorId === connector.id)
      : [],
  );
  const outcome = useMemo(
    () => loginOutcome(connector, login, overview.accounts, before),
    [before, connector, login, overview.accounts],
  );
  useCloseWhenGone(current, close);
  useContinueToSources(connector, login, outcome);

  const { step } = login;
  const name = text(connector.title);
  const inApp = useSignsInInApp(connector);
  // 弹窗按登录 id 挂载，几项授权之间一直有效；关掉窗口再回来就重新开始。
  const [elsewhere, setElsewhere] = useState(false);
  // null：按窗口高度决定。
  const [chosenLarger, setChosenLarger] = useState<boolean | null>(null);
  const short = useShortWindow();
  const larger = chosenLarger ?? short;
  const pageStep =
    inApp &&
    (step.kind === "scan" || step.kind === "browser") &&
    isOfficialLoginUrl(step.url, connector.loginHosts)
      ? step
      : null;
  const showsPage = pageStep !== null && !elsewhere;
  const hasShownPage = useRef(false);
  if (showsPage) hasShownPage.current = true;
  // 几项授权之间会回到“正在确认”，窗口不跟着变小又变大。
  const wide = showsPage || (step.kind === "working" && hasShownPage.current && !elsewhere);
  const titled =
    step.kind === "scan" ||
    step.kind === "browser" ||
    step.kind === "form" ||
    step.kind === "confirm";

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {titled
            ? text(step.title)
            : intl.formatMessage({ id: "connections.login.title" }, { name })}
        </DialogTitle>
        {/* 放大以后位置都让给页面，说明只留一行。 */}
        <DialogDescription
          className={!titled ? "sr-only" : wide && larger ? "line-clamp-1" : undefined}
        >
          {titled
            ? text(step.description)
            : intl.formatMessage({ id: "connections.login.title" }, { name })}
        </DialogDescription>
      </DialogHeader>
      <DialogScroll>
        <div
          className={cn(wide && "flex grow flex-col")}
          data-testid={TID_CONNECTIONS_LOGIN}
          data-step={step.kind}
          // ConnectionsDialogs 按它决定弹窗多大。
          data-login-size={wide ? (larger ? "full" : "page") : undefined}
          aria-live="polite"
        >
          {pageStep && elsewhere ? (
            <Button
              type="button"
              variant="ghost"
              className="mb-3 -ml-1.5"
              data-testid={TID_CONNECTIONS_LOGIN_IN_APP}
              onClick={() => setElsewhere(false)}
            >
              <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
              {intl.formatMessage({ id: "connections.login.page.back" })}
            </Button>
          ) : null}
          {/* 换到另一个链接或另一组字段时重新开始，不沿用上一步填过的内容。 */}
          {pageStep && showsPage ? (
            <LoginOfficialPage
              key={pageStep.url}
              connector={connector}
              step={pageStep}
              addsAccount={before.length > 0}
              larger={larger}
              onToggleLarger={() => setChosenLarger(larger === short ? !short : null)}
              onElsewhere={() => setElsewhere(true)}
            />
          ) : step.kind === "scan" ? (
            <LoginScanStep key={step.url} connector={connector} step={step} />
          ) : step.kind === "browser" ? (
            <LoginBrowserStep key={step.url} connector={connector} loginId={login.id} step={step} />
          ) : step.kind === "form" ? (
            <LoginFormStep
              key={step.fields.map((field) => field.key).join()}
              loginId={login.id}
              step={step}
            />
          ) : step.kind === "confirm" ? (
            <LoginConfirmStep key={step.description["en-US"]} loginId={login.id} step={step} />
          ) : step.kind === "working" ? (
            <WaitingText className="grow justify-center py-10">
              {intl.formatMessage({ id: "connections.login.working" })}
            </WaitingText>
          ) : outcome ? (
            <div className="flex items-start gap-2">
              <CircleCheckIcon className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0 break-words">
                {intl.formatMessage({ id: "connections.login.succeeded" })}
                <LoginOutcomeText connector={connector} outcome={outcome} />
              </div>
            </div>
          ) : step.kind === "failed" ? (
            <div className="flex items-start gap-2" role="alert">
              <CircleAlertIcon
                className="mt-1 size-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div className="min-w-0 break-words">
                <IssueText issue={step.issue} />
              </div>
            </div>
          ) : null}
        </div>
      </DialogScroll>
      <LoginFooter
        connector={connector}
        login={login}
        outcome={outcome}
        pageExpiresAt={pageStep && showsPage ? pageStep.expiresAt : null}
      />
    </>
  );
}

function LoginFooter({
  connector,
  login,
  outcome,
  pageExpiresAt,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
  outcome: LoginOutcome | null;
  /** 正显示着官方页面时，这一步什么时候过期；位置要留给页面，所以和按钮放在一行。 */
  pageExpiresAt: number | null;
}) {
  const { intl } = useMcodeIntl();
  const { close, beginLogin, dismissLogin, onOpenInbox } = useConnections();
  const [pending, track] = usePending();
  const dismiss = () => {
    close();
    void dismissLogin(login.id);
  };

  if (isLoginOngoing(login)) {
    return (
      <DialogFooter className="flex-col items-stretch sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-ui-sm text-foreground-subtle">
          {pageExpiresAt === null ? null : (
            <div className="flex flex-wrap items-center gap-x-3">
              <WaitingText className="text-ui-sm">
                {intl.formatMessage({ id: "connections.login.page.waiting" })}
              </WaitingText>
              <LoginCountdown expiresAt={pageExpiresAt} />
            </div>
          )}
          {intl.formatMessage({ id: "connections.login.closeHint" })}
        </div>
        <Button
          type="button"
          variant="outline"
          size="lg"
          data-testid={TID_CONNECTIONS_LOGIN_CANCEL}
          onClick={dismiss}
        >
          {intl.formatMessage({ id: "connections.login.cancel" })}
        </Button>
      </DialogFooter>
    );
  }
  if (outcome) {
    const toInbox = onOpenInbox !== null && outcome.openInbox;
    return (
      <DialogFooter>
        <Button type="button" variant={toInbox ? "outline" : "default"} size="lg" onClick={dismiss}>
          {intl.formatMessage({ id: "common.gotIt" })}
        </Button>
        {toInbox ? <OpenInboxButton size="lg" onBeforeOpen={dismiss} /> : null}
      </DialogFooter>
    );
  }
  const retryable = canRetryLogin(login);
  return (
    <DialogFooter>
      <Button
        type="button"
        variant={retryable ? "outline" : "default"}
        size="lg"
        disabled={pending}
        onClick={dismiss}
      >
        {intl.formatMessage({ id: "common.close" })}
      </Button>
      {retryable ? (
        <Button
          type="button"
          size="lg"
          disabled={pending}
          data-testid={TID_CONNECTIONS_LOGIN_RETRY}
          onClick={() =>
            void track(() =>
              beginLogin(connector, {
                connectorId: login.connectorId,
                accountId: login.accountId,
                grants: login.grants,
              }),
            )
          }
        >
          {intl.formatMessage({ id: "connections.login.restart" })}
        </Button>
      ) : null}
    </DialogFooter>
  );
}

function useShortWindow(): boolean {
  return useSyncExternalStore(subscribeShortWindow, () => matchMedia(SHORT_WINDOW).matches);
}

function subscribeShortWindow(onChange: () => void): () => void {
  const query = matchMedia(SHORT_WINDOW);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** 另一个窗口取消了这次登录，或应用重启后它已经作废：读到过又没了就关掉弹窗。 */
function useCloseWhenGone(current: ConnectorLogin | undefined, close: () => void): void {
  const seen = useRef(false);
  useEffect(() => {
    if (current) seen.current = true;
    else if (seen.current) close();
  }, [close, current]);
}

/** 授权了文档、还没有选过知识库时，登录成功后直接去选；其他情况留在结果上。 */
function useContinueToSources(
  connector: ConnectorDescriptor,
  login: ConnectorLogin,
  outcome: LoginOutcome | null,
): void {
  const { show, dismissLogin } = useConnections();
  const continued = useRef(false);
  const accountId = login.step.kind === "succeeded" ? login.step.accountId : null;
  useEffect(() => {
    if (!accountId || !outcome?.chooseSources || continued.current) return;
    continued.current = true;
    show({ kind: "sources", connector, accountId, outcome });
    void dismissLogin(login.id);
  }, [accountId, connector, dismissLogin, login.id, outcome, show]);
}
