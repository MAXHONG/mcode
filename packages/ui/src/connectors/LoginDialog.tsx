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
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import { hasRemarks, loginOutcome, type LoginOutcome } from "./connectorGrants.js";
import { canRetryLogin, isAvailable, isLoginOngoing, isOfficialLoginUrl } from "./connectorView.js";
import { DialogScroll } from "./DialogScroll.js";
import { IssueDiagnostics } from "./IssueDiagnostics.js";
import { LoginBrowserStep } from "./LoginBrowserStep.js";
import { LoginConfirmStep } from "./LoginConfirmStep.js";
import { LoginFailureText } from "./LoginFailureText.js";
import { LoginFormStep } from "./LoginFormStep.js";
import { LoginIntro, LoginIntroActions, startsWithoutFacts } from "./LoginIntro.js";
import { LoginCountdown } from "./LoginLink.js";
import { LoginOfficialPage } from "./LoginOfficialPage.js";
import { LoginOutcomeActions } from "./LoginOutcomeActions.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { LoginScanStep } from "./LoginScanStep.js";
import { LoginWorkingStep } from "./LoginWorkingStep.js";
import { useSignsInInApp } from "./useSignsInInApp.js";
import { WaitingText } from "./WaitingText.js";
import { spaceLatin } from "./spaceLatin.js";

/**
 * 窗口矮到、或窄到放不下完整的说明和二维码。笔记本的 1366×768、缩放到 150% 的 1080p 都在里面，
 * 1200×800 的默认窗口不在。
 */
const SMALL_WINDOW = "(max-height: 48rem), (max-width: 40rem)";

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
  const [typed, setTyped] = useState<Record<string, string>>({});
  const current = overview.logins.find((login) => login.id === initialLogin.id);
  const login = current ?? initialLogin;
  // 连接另一个账号，登录的却还是原来的人时，服务会并进原来的账号，要说清楚没有增加。
  // 已经存下一项的，刚连上的账号也在概况里，分不出是不是原来就有的，不说。
  const [before] = useState(() =>
    isLoginOngoing(initialLogin) && initialLogin.accountId === null && !initialLogin.connected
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
  const inApp = useSignsInInApp(connector);
  // 弹窗按登录 id 挂载，几项授权之间一直有效；关掉窗口再回来就重新开始。
  // 系统浏览器正停在这一页的，再回来时还是请他去浏览器，不在这里另外打开一份。
  const [elsewhere, setElsewhere] = useState(
    initialLogin.step.kind === "browser" && initialLogin.step.continued === true,
  );
  // null：按窗口大小决定。
  const [chosenLarger, setChosenLarger] = useState<boolean | null>(null);
  const small = useSmallWindow();
  const larger = chosenLarger ?? small;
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
  const title = spaceLatin(
    intl.formatMessage(
      { id: login.accountId === null ? "connections.connect.title" : "connections.login.title" },
      { name: text(connector.title) },
    ),
  );
  const introduced = isLoginOngoing(login) && startsWithoutFacts(connector, login);
  const full = wide && larger;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {titled ? text(step.title) : title}
        </DialogTitle>
        {/* 放大以后位置都让给页面，说明只留一行。 */}
        <DialogDescription className={!titled ? "sr-only" : full ? "line-clamp-1" : undefined}>
          {titled ? text(step.description) : title}
        </DialogDescription>
        {introduced ? <LoginIntro connector={connector} login={login} larger={full} /> : null}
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
              onToggleLarger={() => setChosenLarger(larger === small ? !small : null)}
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
              kept={typed}
              onKeep={(values) => setTyped((previous) => ({ ...previous, ...values }))}
            />
          ) : step.kind === "confirm" ? (
            <LoginConfirmStep key={step.description["en-US"]} loginId={login.id} step={step} />
          ) : step.kind === "working" ? (
            <LoginWorkingStep step={step} connected={login.connected === true} />
          ) : outcome ? (
            <div className="flex items-start gap-2">
              <CircleCheckIcon className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0 flex-1 break-words">
                <LoginOutcomeText connector={connector} outcome={outcome} />
              </div>
            </div>
          ) : step.kind === "failed" ? (
            <div className="flex items-start gap-2" role="alert">
              <CircleAlertIcon
                className="mt-1 size-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 break-words">
                <LoginFailureText login={login} issue={step.issue} />
                <IssueDiagnostics connectorId={connector.id} issue={step.issue} />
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
        introActions={introduced && full}
      />
    </>
  );
}

function LoginFooter({
  connector,
  login,
  outcome,
  pageExpiresAt,
  introActions,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
  outcome: LoginOutcome | null;
  /** 正显示着官方页面时，这一步什么时候过期；位置要留给页面，所以和按钮放在一行。 */
  pageExpiresAt: number | null;
  /** 页面放大时上面没有地方，“详细说明”和“选择授权范围”放到这里。 */
  introActions: boolean;
}) {
  const { intl } = useMcodeIntl();
  const { overview, close, beginLogin, dismissLogin } = useConnections();
  const [pending, track] = usePending();
  const dismiss = () => {
    close();
    void dismissLogin(login.id);
  };

  if (isLoginOngoing(login)) {
    const cancel = () => {
      dismiss();
      // 已经存下的照常用，不说一声会让人以为全取消了。
      if (login.connected)
        toast(intl.formatMessage({ id: "connections.login.stopped" }), { variant: "success" });
    };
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
          {/* 页面放大时只留一行，折行会挤掉半个二维码。 */}
          <p className={cn(introActions && "line-clamp-1")}>
            {intl.formatMessage({
              id: login.connected ? "connections.login.savedHint" : "connections.login.closeHint",
            })}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {introActions ? <LoginIntroActions connector={connector} login={login} /> : null}
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="max-sm:grow"
            data-testid={TID_CONNECTIONS_LOGIN_CANCEL}
            onClick={cancel}
          >
            {intl.formatMessage({
              id: login.connected ? "connections.login.stop" : "connections.login.cancel",
            })}
          </Button>
        </div>
      </DialogFooter>
    );
  }
  if (outcome) {
    return (
      <DialogFooter>
        <LoginOutcomeActions connector={connector} loginId={login.id} outcome={outcome} size="lg" />
      </DialogFooter>
    );
  }
  const retryable = canRetryLogin(login) && isAvailable(overview, connector.id);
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

function useSmallWindow(): boolean {
  return useSyncExternalStore(subscribeSmallWindow, () => matchMedia(SMALL_WINDOW).matches);
}

function subscribeSmallWindow(onChange: () => void): () => void {
  const query = matchMedia(SMALL_WINDOW);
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

/**
 * 授权了文档、又没有替他选好知识库的（插件带来的连接器都是），登录成功后直接去选。
 * 自动选过的留在结果上；还有别的要告诉用户时也留下，结果里有去选的按钮。
 */
function useContinueToSources(
  connector: ConnectorDescriptor,
  login: ConnectorLogin,
  outcome: LoginOutcome | null,
): void {
  const { show, dismissLogin } = useConnections();
  const continued = useRef(false);
  const accountId = login.step.kind === "succeeded" ? login.step.accountId : null;
  useEffect(() => {
    if (!accountId || !outcome?.chooseSources || outcome.sources || continued.current) return;
    if (hasRemarks(outcome)) return;
    continued.current = true;
    show({ kind: "sources", connector, accountId, purpose: "first" });
    void dismissLogin(login.id);
  }, [accountId, connector, dismissLogin, login.id, outcome, show]);
}
