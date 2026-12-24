import { TID_CONNECTIONS_CARD, TID_CONNECTIONS_CONNECT, testId } from "@mcode/shared/test-ids";
import type { ConnectorDescriptor } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import { AccountPanel } from "./AccountPanel.js";
import { useConnections, usePending } from "./connectionsController.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import type { ConnectorGroup } from "./connectorView.js";
import { LoginNotice } from "./LoginNotice.js";

export function ConnectorCard({ group }: { group: ConnectorGroup }) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { dialog, dismissing, connect } = useConnections();
  const [pending, track] = usePending();
  const { connector, accounts, login } = group;
  const name = connector ? text(connector.title) : group.id;
  // 登录弹窗开着时不在卡片上重复显示同一件事。
  const visibleLogin =
    login && dialog?.kind !== "login" && !dismissing.has(login.id) ? login : null;

  return (
    <section
      aria-label={name}
      className="overflow-hidden rounded-xl border border-card-border bg-card"
      data-testid={testId(TID_CONNECTIONS_CARD, group.id)}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        <ConnectorIcon icon={connector?.icon ?? "generic"} className="size-8" />
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 break-words text-ui-base font-medium text-foreground">{name}</h3>
            {connector && !connector.verified ? (
              <PanelChip tone={connector.verifiedNote ? "neutral" : "warning"}>
                {intl.formatMessage({
                  id: connector.verifiedNote
                    ? "connections.partlyVerified"
                    : "connections.unverified",
                })}
              </PanelChip>
            ) : null}
          </div>
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: `connections.card.${cardSummary(connector)}` })}
          </p>
        </div>
        {connector ? (
          <Button
            type="button"
            size="lg"
            variant={accounts.length === 0 ? "default" : "outline"}
            disabled={pending}
            data-focus-fallback
            data-testid={testId(TID_CONNECTIONS_CONNECT, connector.id)}
            onClick={() => void track(() => connect(connector))}
          >
            {intl.formatMessage({
              id: accounts.length === 0 ? "connections.connect" : "connections.connectAnother",
            })}
          </Button>
        ) : null}
      </div>
      {connector && visibleLogin ? (
        <div className="px-4 pb-3">
          <LoginNotice connector={connector} login={visibleLogin} />
        </div>
      ) : null}
      {accounts.map((account) => (
        <AccountPanel key={account.id} connector={connector} account={account} />
      ))}
    </section>
  );
}

/** 一句话说明能做什么，由能力决定。 */
function cardSummary(connector: ConnectorDescriptor | null): string {
  if (!connector) return "missing";
  const { documents, messages } = connector.capabilities;
  if (documents && messages) return "documentsAndMessages";
  if (messages) return "messages";
  return documents?.listing === "search" ? "documentsSearch" : "documents";
}
