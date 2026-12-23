import { useEffect, useMemo, useRef } from "react";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import type { ConnectorDescriptor, ConnectorLogin } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN,
  TID_CONNECTIONS_LOGIN_CANCEL,
  TID_CONNECTIONS_LOGIN_RETRY,
} from "@mcode/shared/test-ids";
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
import { canRetryLogin, isLoginOngoing } from "./connectorView.js";
import { DialogScroll } from "./DialogScroll.js";
import { IssueText } from "./IssueText.js";
import { LoginBrowserStep } from "./LoginBrowserStep.js";
import { LoginConfirmStep } from "./LoginConfirmStep.js";
import { LoginFormStep } from "./LoginFormStep.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { LoginScanStep } from "./LoginScanStep.js";
import { OpenInboxButton } from "./OpenInboxButton.js";
import { WaitingText } from "./WaitingText.js";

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
  const outcome = useMemo(
    () => loginOutcome(connector, login, overview.accounts),
    [connector, login, overview.accounts],
  );
  useCloseWhenGone(current, close);
  useContinueToSources(connector, login, outcome);

  const { step } = login;
  const name = text(connector.title);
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
        <DialogDescription className={titled ? undefined : "sr-only"}>
          {titled
            ? text(step.description)
            : intl.formatMessage({ id: "connections.login.title" }, { name })}
        </DialogDescription>
      </DialogHeader>
      <DialogScroll>
        <div data-testid={TID_CONNECTIONS_LOGIN} data-step={step.kind} aria-live="polite">
          {/* 换到另一个链接或另一组字段时重新开始，不沿用上一步填过的内容。 */}
          {step.kind === "scan" ? (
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
            <WaitingText className="justify-center py-10">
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
      <LoginFooter connector={connector} login={login} outcome={outcome} />
    </>
  );
}

function LoginFooter({
  connector,
  login,
  outcome,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
  outcome: LoginOutcome | null;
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
        <span className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "connections.login.closeHint" })}
        </span>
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
