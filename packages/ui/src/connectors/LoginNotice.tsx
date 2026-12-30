import type { ConnectorDescriptor, ConnectorLogin } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN_CANCEL,
  TID_CONNECTIONS_LOGIN_NOTICE,
  TID_CONNECTIONS_LOGIN_RESUME,
  TID_CONNECTIONS_LOGIN_RETRY,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { useConnectorText } from "./connectorText.js";
import { loginOutcome } from "./connectorGrants.js";
import { canRetryLogin } from "./connectorView.js";
import { IssueDiagnostics } from "./IssueDiagnostics.js";
import { LoginFailureText } from "./LoginFailureText.js";
import { LoginOutcomeActions } from "./LoginOutcomeActions.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";

/** 登录弹窗关掉之后，登录还在继续或已经有结果时，在卡片上接着显示。 */
export function LoginNotice({
  connector,
  login,
}: {
  connector: ConnectorDescriptor;
  login: ConnectorLogin;
}) {
  const { intl } = useMcodeIntl();
  const { overview, show, beginLogin, dismissLogin } = useConnections();
  const [pending, track] = usePending();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });
  const connectorText = useConnectorText();
  const dismiss = () => dismissLogin(login.id);
  const { step } = login;
  const outcome = loginOutcome(connector, login, overview.accounts);

  if (step.kind === "failed") {
    return (
      <PanelNotice
        tone="danger"
        data-testid={TID_CONNECTIONS_LOGIN_NOTICE}
        action={
          <div className="flex flex-wrap gap-2">
            {canRetryLogin(login) ? (
              <Button
                type="button"
                variant="outline"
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
                {text("login.restart")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" disabled={pending} onClick={() => void dismiss()}>
              {intl.formatMessage({ id: "common.close" })}
            </Button>
          </div>
        }
      >
        <p>{text("login.failed")}</p>
        <LoginFailureText login={login} issue={step.issue} />
        <IssueDiagnostics connectorId={connector.id} issue={step.issue} />
      </PanelNotice>
    );
  }

  if (step.kind === "succeeded" && outcome) {
    return (
      <PanelNotice
        tone="neutral"
        data-testid={TID_CONNECTIONS_LOGIN_NOTICE}
        action={
          <div className="flex flex-wrap gap-2">
            <LoginOutcomeActions connector={connector} loginId={login.id} outcome={outcome} />
          </div>
        }
      >
        <LoginOutcomeText connector={connector} outcome={outcome} />
      </PanelNotice>
    );
  }

  return (
    <PanelNotice
      tone="progress"
      data-testid={TID_CONNECTIONS_LOGIN_NOTICE}
      action={
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            data-testid={TID_CONNECTIONS_LOGIN_RESUME}
            onClick={() => show({ kind: "login", connector, login })}
          >
            {text("login.resume")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            data-testid={TID_CONNECTIONS_LOGIN_CANCEL}
            onClick={() => void dismiss()}
          >
            {text(login.connected ? "login.stop" : "login.cancel")}
          </Button>
        </div>
      }
    >
      {step.kind === "working" && step.progress
        ? connectorText(step.progress.text)
        : text(
            step.kind === "working"
              ? "login.working"
              : login.connected
                ? "login.unfinishedGrants"
                : "login.unfinished",
          )}
    </PanelNotice>
  );
}
