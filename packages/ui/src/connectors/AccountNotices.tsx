import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { useGrantNames } from "./connectorText.js";
import {
  grantStateOf,
  isSignedOutByUser,
  reloginGrants,
  requestableGrants,
} from "./connectorView.js";
import { IssueText } from "./IssueText.js";

/** 需要用户处理或知道的事：登录失效、同步出错、缺授权、已停用、由另一个 Mcode 同步。 */
export function AccountNotices({
  connector,
  account,
}: {
  connector: ConnectorDescriptor | null;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { run, beginLogin } = useConnections();
  const [pending, track] = usePending();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });

  if (!account.signedIn) {
    const byUser = isSignedOutByUser(account);
    return (
      <PanelNotice
        tone={byUser ? "neutral" : "warning"}
        action={
          connector ? (
            <Button
              type="button"
              variant={byUser ? "outline" : "default"}
              disabled={pending}
              onClick={() =>
                void track(() =>
                  beginLogin(connector, {
                    connectorId: connector.id,
                    accountId: account.id,
                    grants: reloginGrants(connector, account),
                  }),
                )
              }
            >
              {text("account.relogin")}
            </Button>
          ) : null
        }
      >
        {account.issue ? <IssueText issue={account.issue} /> : text("account.endedNote")}
      </PanelNotice>
    );
  }

  return (
    <>
      {account.issue ? (
        <PanelNotice tone="warning">
          <IssueText issue={account.issue} />
        </PanelNotice>
      ) : null}
      {connector ? <GrantNotices connector={connector} account={account} /> : null}
      {account.paused ? (
        <PanelNotice
          tone="neutral"
          action={
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() =>
                void track(() =>
                  run("pause", (service) =>
                    service.editAccount({ kind: "pause", accountId: account.id, paused: false }),
                  ),
                )
              }
            >
              {text("account.resume")}
            </Button>
          }
        >
          {text("account.pausedNote")}
        </PanelNotice>
      ) : account.handledElsewhere ? (
        <PanelNotice tone="neutral">{text("account.handledElsewhere")}</PanelNotice>
      ) : null}
    </>
  );
}

function GrantNotices({
  connector,
  account,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { show } = useConnections();
  const names = useGrantNames(connector);
  // 可选的授权没给是用户自己选的，不当成问题；给过又过期的要说。
  const needed = requestableGrants(connector, account).filter(
    (grant) => grant.required || grantStateOf(account, grant.id) === "expired",
  );
  const reviewing = connector.grants.filter(
    (grant) => grantStateOf(account, grant.id) === "pending-review",
  );
  const message = (id: string, grants: typeof needed) =>
    intl.formatMessage({ id: `connections.${id}` }, { grants: names(grants.map(({ id }) => id)) });

  return (
    <>
      {needed.length > 0 ? (
        <PanelNotice
          tone="warning"
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => show({ kind: "connect", connector, account })}
            >
              {intl.formatMessage({ id: "connections.grant.request" })}
            </Button>
          }
        >
          {message("grant.needed", needed)}
        </PanelNotice>
      ) : null}
      {reviewing.length > 0 ? (
        <PanelNotice tone="neutral">{message("grant.reviewing", reviewing)}</PanelNotice>
      ) : null}
    </>
  );
}
