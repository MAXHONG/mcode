import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { grantStateOf, isMessaging, neededGrants, reloginGrants } from "./connectorGrants.js";
import { useGrantNames } from "./connectorText.js";
import { isSignedOutByUser, isSigningIn } from "./connectorView.js";
import { IssueText } from "./IssueText.js";

/** 需要用户处理或知道的事：登录失效、同步出错、缺授权、已停用、由另一个 Mcode 同步。收消息的事由 AccountMessages 说。 */
export function AccountNotices({
  connector,
  account,
}: {
  connector: ConnectorDescriptor | null;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { overview, run, show, beginLogin } = useConnections();
  const [pending, track] = usePending();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });

  const relogin = async (target: ConnectorDescriptor) => {
    const grants = reloginGrants(target, account);
    // 没有记下原来有哪些授权，请用户重新选。
    if (grants.length === 0) return show({ kind: "connect", connector: target, account });
    await beginLogin(target, { connectorId: target.id, accountId: account.id, grants });
  };

  // 连接器停下了：卡片上面已经写了原因，账号这里没有能做的事。
  if (!connector && account.issue?.code === "connector-disabled") return null;

  // 正在登录：缺的和失效的多半马上就补上，登录窗口和卡片上的提示已经在说了。
  const signingIn = isSigningIn(overview, account.connectorId);

  if (!account.signedIn) {
    if (signingIn) return null;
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
              onClick={() => void track(() => relogin(connector))}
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
      {account.issue && !signingIn ? (
        <PanelNotice tone="warning">
          <IssueText issue={account.issue} />
        </PanelNotice>
      ) : null}
      {connector && !signingIn ? <GrantNotices connector={connector} account={account} /> : null}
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
  const needed = neededGrants(connector, account).filter((grant) => !isMessaging(grant));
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
