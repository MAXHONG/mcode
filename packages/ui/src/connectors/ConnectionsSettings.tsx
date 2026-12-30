import { CloudOffIcon, PlugIcon } from "lucide-react";
import type { IConnectorsService } from "@mcode/services";
import type { ConnectorsOverview } from "@mcode/shared";
import { TID_CONNECTIONS_PAGE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelNotice } from "@/panel-kit/index.js";
import { ConnectionsDialogs } from "./ConnectionsDialogs.js";
import { ConnectorCard } from "./ConnectorCard.js";
import type { ConnectionsSettingsProps } from "./contract.js";
import { ConnectionsContext, useConnectionsController } from "./connectionsController.js";
import { connectorIssueText } from "./connectorErrors.js";
import { useConnectorsOverview, useLibraryCountsRefresh } from "./connectorsOverviewStore.js";
import { groupByConnector } from "./connectorView.js";
import { ConnectorPluginsSection } from "./plugins/ConnectorPluginsSection.js";
import { useConnectorPlugins } from "./plugins/connectorPluginsStore.js";
import { awaitsDecision } from "./plugins/pluginConnectorView.js";
import { useConnectorServices } from "./useConnectorServices.js";
import { WaitingText } from "./WaitingText.js";

/** 设置 › 连接。 */
export function ConnectionsSettings({
  onOpenLibrary,
  onOpenInbox,
  onOpenPluginStore,
}: ConnectionsSettingsProps) {
  const { intl } = useMcodeIntl();
  const { connectors } = useConnectorServices();
  const { state, refresh } = useConnectorsOverview();
  useLibraryCountsRefresh();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid={TID_CONNECTIONS_PAGE}>
      <div className="flex max-w-2xl flex-col gap-1 text-foreground-subtle">
        <p className="text-ui-base">{text("intro")}</p>
        <p className="text-ui-sm">{text("notBots")}</p>
      </div>
      {state.status === "ready" && connectors ? (
        <ConnectionsContent
          service={connectors}
          overview={state.overview}
          refresh={refresh}
          onOpenLibrary={onOpenLibrary ?? null}
          onOpenInbox={onOpenInbox ?? null}
          onOpenPluginStore={onOpenPluginStore ?? null}
        />
      ) : state.status === "failed" ? (
        <PanelNotice
          tone="danger"
          role="alert"
          action={
            <Button type="button" variant="outline" onClick={() => void refresh()}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {intl.formatMessage(
            { id: "connections.loadFailed" },
            { reason: connectorIssueText(intl, state.issue) },
          )}
        </PanelNotice>
      ) : state.status === "loading" ? (
        <WaitingText className="py-8">{intl.formatMessage({ id: "common.loading" })}</WaitingText>
      ) : (
        <PanelEmpty
          icon={CloudOffIcon}
          title={text("unavailable.title")}
          description={text("unavailable.description")}
        />
      )}
    </div>
  );
}

function ConnectionsContent({
  service,
  overview,
  refresh,
  onOpenLibrary,
  onOpenInbox,
  onOpenPluginStore,
}: {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  refresh(): Promise<void>;
  onOpenLibrary: NonNullable<ConnectionsSettingsProps["onOpenLibrary"]> | null;
  onOpenInbox: (() => void) | null;
  onOpenPluginStore: (() => void) | null;
}) {
  const { intl } = useMcodeIntl();
  const controller = useConnectionsController({
    service,
    overview,
    refresh,
    onOpenLibrary,
    onOpenInbox,
    onOpenPluginStore,
  });
  const groups = groupByConnector(overview);
  // 允许了的、有账号的都在自己的卡片里，下面一节只列剩下的，同一个连接器不出现两次。
  const carded = new Set(groups.map(({ id }) => id));
  const plugins = useConnectorPlugins().state.overview?.filter(({ id }) => !carded.has(id)) ?? [];
  const cards =
    groups.length === 0 ? (
      <PanelEmpty
        key="cards"
        icon={PlugIcon}
        title={intl.formatMessage({ id: "connections.empty.title" })}
        description={intl.formatMessage({ id: "connections.empty.description" })}
      />
    ) : (
      <ul key="cards" className="flex flex-col gap-4">
        {groups.map((group) => (
          <li key={group.id}>
            <ConnectorCard group={group} />
          </li>
        ))}
      </ul>
    );
  const others = <ConnectorPluginsSection key="plugins" plugins={plugins} />;

  return (
    <ConnectionsContext.Provider value={controller}>
      {/* 等用户决定的排在账号前面，不用翻到底才看见。带 key 是为了换位置时不重建，焦点还能回来。 */}
      {plugins.some(awaitsDecision) ? [others, cards] : [cards, others]}
      <ConnectionsDialogs />
    </ConnectionsContext.Provider>
  );
}
