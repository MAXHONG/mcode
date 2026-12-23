import { useEffect, useRef } from "react";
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
import { Spinner } from "@/components/ui/spinner.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import { isLoginOngoing } from "./connectorView.js";
import { DialogScroll } from "./DialogScroll.js";
import { IssueText } from "./IssueText.js";
import { LoginBrowserStep } from "./LoginBrowserStep.js";
import { LoginFormStep } from "./LoginFormStep.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { LoginScanStep } from "./LoginScanStep.js";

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
  useCloseWhenGone(current, close);
  useContinueToSources(connector, login);

  const { step } = login;
  const name = text(connector.title);
  const titled = step.kind === "scan" || step.kind === "browser" || step.kind === "form";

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
          ) : step.kind === "working" ? (
            <div className="flex items-center justify-center gap-2 py-10 text-foreground-subtle">
              <Spinner />
              {intl.formatMessage({ id: "connections.login.working" })}
            </div>
          ) : step.kind === "succeeded" ? (
            <div className="flex items-start gap-2">
              <CircleCheckIcon className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0 break-words">
                {intl.formatMessage({ id: "connections.login.succeeded" })}
                <LoginOutcomeText connector={connector} outcome={step} />
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-2" role="alert">
              <CircleAlertIcon
                className="mt-1 size-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div className="min-w-0 break-words">
                <IssueText issue={step.issue} />
              </div>
            </div>
          )}
        </div>
      </DialogScroll>
      <LoginFooter connector={connector} login={login} />
    </>
  );
}

function LoginFooter({
  connector,
  login,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
}) {
  const { intl } = useMcodeIntl();
  const { close, beginLogin, dismissLogin } = useConnections();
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
  if (login.step.kind === "succeeded") {
    return (
      <DialogFooter>
        <Button type="button" size="lg" onClick={dismiss}>
          {intl.formatMessage({ id: "common.gotIt" })}
        </Button>
      </DialogFooter>
    );
  }
  return (
    <DialogFooter>
      <Button type="button" variant="outline" size="lg" disabled={pending} onClick={dismiss}>
        {intl.formatMessage({ id: "common.close" })}
      </Button>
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

/** 第一次连接成功后直接去选知识库；重新登录的账号已经选过，留在结果上。 */
function useContinueToSources(connector: ConnectorDescriptor, login: ConnectorLogin): void {
  const { overview, show, dismissLogin } = useConnections();
  const continued = useRef(false);
  const { step } = login;
  useEffect(() => {
    if (step.kind !== "succeeded" || continued.current) return;
    const account = overview.accounts.find((item) => item.id === step.accountId);
    if (!connector.capabilities.documents || (account && account.sources.length > 0)) return;
    continued.current = true;
    show({
      kind: "sources",
      connector,
      accountId: step.accountId,
      outcome: { missingGrants: step.missingGrants, note: step.note },
    });
    void dismissLogin(login.id);
  }, [connector, dismissLogin, login.id, overview.accounts, show, step]);
}
