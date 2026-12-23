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
import { loginOutcome } from "./connectorGrants.js";
import { canRetryLogin } from "./connectorView.js";
import { IssueText } from "./IssueText.js";
import { LoginOutcomeText } from "./LoginOutcomeText.js";
import { OpenInboxButton } from "./OpenInboxButton.js";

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
        <IssueText issue={step.issue} />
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
            {outcome.chooseSources ? (
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  show({ kind: "sources", connector, accountId: step.accountId, outcome });
                  void dismiss();
                }}
              >
                {text("source.choose")}
              </Button>
            ) : null}
            {outcome.openInbox ? (
              <OpenInboxButton
                variant={outcome.chooseSources ? "outline" : "default"}
                onBeforeOpen={() => void dismiss()}
              />
            ) : null}
            <Button type="button" variant="ghost" disabled={pending} onClick={() => void dismiss()}>
              {intl.formatMessage({ id: "common.gotIt" })}
            </Button>
          </div>
        }
      >
        {text("login.succeeded")}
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
            {text("login.cancel")}
          </Button>
        </div>
      }
    >
      {text(step.kind === "working" ? "login.working" : "login.unfinished")}
    </PanelNotice>
  );
}
