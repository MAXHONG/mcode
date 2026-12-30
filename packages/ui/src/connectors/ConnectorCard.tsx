import { useId } from "react";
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
import { usePluginConnector } from "./plugins/connectorPluginsStore.js";
import { PluginCardDetails } from "./plugins/PluginCardDetails.js";
import { isPluginConnector } from "./plugins/pluginConnectorView.js";

export function ConnectorCard({ group }: { group: ConnectorGroup }) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { dialog, dismissing, connect } = useConnections();
  const [pending, track] = usePending();
  const { connector, available, accounts, login } = group;
  const plugin = usePluginConnector(group.id);
  const nameId = useId();
  // 停下的连接器没有名字可查时写成“插件里的连接器”，不显示内部 id。
  const name = connector
    ? text(connector.title)
    : isPluginConnector(group.id)
      ? intl.formatMessage({ id: "connections.plugins.unnamed" })
      : group.id;
  // 登录弹窗开着时不在卡片上重复显示同一件事；连接器没在运行时登录不了，原因写在插件那一段。
  const visibleLogin =
    login && available && dialog?.kind !== "login" && !dismissing.has(login.id) ? login : null;

  return (
    <section
      aria-label={name}
      className="overflow-hidden rounded-xl border border-card-border bg-card"
      data-connector-id={group.id}
      data-testid={testId(TID_CONNECTIONS_CARD, group.id)}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        <ConnectorIcon icon={connector?.icon ?? "generic"} className="size-8" />
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              id={nameId}
              className="min-w-0 break-words text-ui-base font-medium text-foreground"
            >
              {name}
            </h3>
            {isPluginConnector(group.id) ? (
              <PanelChip tone="neutral">
                {intl.formatMessage({ id: "connections.plugins.chip" })}
              </PanelChip>
            ) : connector && !connector.verified ? (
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
        {connector && available ? (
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
      {plugin ? (
        <PluginCardDetails entry={plugin} accounts={accounts.length} describedBy={nameId} />
      ) : null}
      {connector && visibleLogin ? (
        <div className="px-4 pb-3">
          <LoginNotice connector={connector} login={visibleLogin} />
        </div>
      ) : null}
      {accounts.map((account) => (
        <AccountPanel key={account.id} connector={available ? connector : null} account={account} />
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
