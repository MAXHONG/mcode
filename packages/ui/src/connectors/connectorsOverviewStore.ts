import { useCallback, useMemo } from "react";
import {
  CONNECTORS_BROADCAST_CHANNEL,
  type IBroadcastService,
  type IConnectorsService,
} from "@mcode/services";
import type { ConnectorIssueCode, ConnectorsOverview } from "@mcode/shared";
import {
  createServiceOverviewStore,
  useServiceOverviewState,
  type ServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import { requestSettingsSection } from "@/lib/settingsNavigation.js";
import type { ConnectorsSummary } from "./contract.js";
import { isConnectorsUnavailable, reportConnectorFailure } from "./connectorErrors.js";
import { useConnectorText } from "./connectorText.js";
import { useConnectorServices } from "./useConnectorServices.js";

export type ConnectorsOverviewState = ServiceOverviewState<ConnectorsOverview, ConnectorIssueCode>;

type ConnectorsOverviewStore = ServiceOverviewStore<ConnectorsOverview, ConnectorIssueCode>;

const storesByService = new WeakMap<IConnectorsService, ConnectorsOverviewStore>();

function overviewStoreOf(
  service: IConnectorsService,
  broadcast: IBroadcastService,
): ConnectorsOverviewStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createServiceOverviewStore({
      broadcast,
      channel: CONNECTORS_BROADCAST_CHANNEL,
      read: () => service.getOverview(),
      isUnavailable: isConnectorsUnavailable,
      report: (error) => reportConnectorFailure("overview", error),
    });
    storesByService.set(service, store);
  }
  return store;
}

export function useConnectorsOverview(): {
  state: ConnectorsOverviewState;
  refresh(): Promise<void>;
} {
  const { connectors, broadcast } = useConnectorServices();
  const store = connectors && broadcast ? overviewStoreOf(connectors, broadcast) : null;
  const state = useServiceOverviewState(store);
  const refresh = useCallback(async () => store?.refresh(), [store]);
  return { state, refresh };
}

/** 还没读到时按没有处理，避免手机远控先闪出入口再消失。 */
export function useConnectorsSummary(): ConnectorsSummary {
  const { state } = useConnectorsOverview();
  const text = useConnectorText();
  const { status, overview } = state;
  return useMemo(() => {
    const accounts = overview?.accounts ?? [];
    const products = (overview?.connectors ?? []).map((connector) => {
      const own = accounts.filter((account) => account.connectorId === connector.id);
      return {
        id: connector.id,
        name: text(connector.title),
        accounts: own.length,
        sources: own.flatMap((account) => account.sources.map(({ id, name }) => ({ id, name }))),
      };
    });
    return {
      available: status === "ready" || status === "failed",
      nameOf: (connectorId) =>
        products.find((product) => product.id === connectorId)?.name ?? connectorId,
      accounts: accounts.length,
      products,
    };
  }, [overview, status, text]);
}

/** 打开设置 › 连接；设置页已经打开时直接切换分区。 */
export function openConnectionsSettings(): void {
  requestSettingsSection("connections");
}
