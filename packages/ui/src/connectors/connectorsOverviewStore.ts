import { useCallback, useEffect, useMemo } from "react";
import {
  CONNECTORS_BROADCAST_CHANNEL,
  LIBRARY_BROADCAST_CHANNEL,
  type IBroadcastService,
  type IConnectorsService,
} from "@mcode/services";
import type { ConnectorIssueCode, ConnectorsOverview } from "@mcode/shared";
import {
  createServiceOverviewStore,
  subscribeServiceChanges,
  useServiceOverviewState,
  type ServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import { requestSettingsSection } from "@/lib/settingsNavigation.js";
import type { ConnectorsSummary } from "./contract.js";
import { isConnectorsUnavailable, reportConnectorFailure } from "./connectorErrors.js";
import { usesDocuments } from "./connectorGrants.js";
import { useConnectorText } from "./connectorText.js";
import { useConnectorServices } from "./useConnectorServices.js";

export type ConnectorsOverviewState = ServiceOverviewState<ConnectorsOverview, ConnectorIssueCode>;

type ConnectorsOverviewStore = ServiceOverviewStore<ConnectorsOverview, ConnectorIssueCode>;

/** 整理一篇就会广播一次，数量晚两秒更新没有影响。 */
const COUNTS_INTERVAL_MS = 2_000;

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

/** 当前连接没有连接器服务时为 null。只关心其中一点的地方自己订阅，不跟着整份概况重新渲染。 */
export function useConnectorsOverviewStore(): ConnectorsOverviewStore | null {
  const { connectors, broadcast } = useConnectorServices();
  return connectors && broadcast ? overviewStoreOf(connectors, broadcast) : null;
}

export function useConnectorsOverview(): {
  state: ConnectorsOverviewState;
  refresh(): Promise<void>;
} {
  const store = useConnectorsOverviewStore();
  const state = useServiceOverviewState(store);
  const refresh = useCallback(async () => store?.refresh(), [store]);
  return { state, refresh };
}

/**
 * 各来源的文档数量归资料库所有，整理、移除文档不会触发连接的广播，因此“连接”页打开时重新读一次，
 * 之后跟着资料库的广播更新。其他页面只用名称，不需要跟。
 */
export function useLibraryCountsRefresh(): void {
  const { connectors, broadcast } = useConnectorServices();
  const store = connectors && broadcast ? overviewStoreOf(connectors, broadcast) : null;
  useEffect(() => {
    if (!store || !broadcast) return;
    const refresh = () => void store.refresh();
    // 还没读过时，订阅本身就会读。
    if (store.getState().status === "ready") refresh();
    return subscribeServiceChanges(
      broadcast,
      LIBRARY_BROADCAST_CHANNEL,
      refresh,
      COUNTS_INTERVAL_MS,
    );
  }, [broadcast, store]);
}

/** 还没读到时按没有处理，避免手机远控先闪出入口再消失。 */
export function useConnectorsSummary(): ConnectorsSummary {
  const { state } = useConnectorsOverview();
  const text = useConnectorText();
  const { status, overview } = state;
  return useMemo(() => {
    const connectors = overview?.connectors ?? [];
    const formerOf = (id: string) => overview?.former?.find((connector) => connector.id === id);
    const connectorOf = (id: string) => connectors.find((connector) => connector.id === id) ?? null;
    // 只用来收消息的账号没有文档可以同步，资料库不该催着它选知识库。
    const accounts = (overview?.accounts ?? []).filter((account) =>
      usesDocuments(connectorOf(account.connectorId), account),
    );
    const withDocuments = connectors.filter(({ capabilities }) => capabilities.documents !== null);
    const products = withDocuments.map((connector) => {
      const own = accounts.filter((account) => account.connectorId === connector.id);
      return {
        id: connector.id,
        name: text(connector.title),
        editing: connector.capabilities.documents?.editing === true,
        accounts: own.length,
        signedIn: own.filter((account) => account.signedIn).length,
        sources: own.flatMap((account) => account.sources.map(({ id, name }) => ({ id, name }))),
      };
    });
    return {
      available: status === "ready" || status === "failed",
      nameOf: (connectorId) => {
        const known = connectorOf(connectorId) ?? formerOf(connectorId);
        return known ? text(known.title) : connectorId;
      },
      isUninstalled: (connectorId) => formerOf(connectorId)?.installed === false,
      accounts: accounts.length,
      products,
    };
  }, [overview, status, text]);
}

/** 打开设置 › 连接；设置页已经打开时直接切换分区。 */
export function openConnectionsSettings(): void {
  requestSettingsSection("connections");
}
