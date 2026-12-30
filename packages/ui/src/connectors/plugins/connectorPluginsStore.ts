import {
  CONNECTORS_BROADCAST_CHANNEL,
  type IBroadcastService,
  type IConnectorPluginsService,
} from "@mcode/services";
import type { ConnectorIssueCode, ConnectorPluginEntry } from "@mcode/shared";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import {
  createServiceOverviewStore,
  isServiceChannelUnavailable,
  useServiceOverviewState,
  type ServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import { reportConnectorFailure } from "../connectorErrors.js";

type ConnectorPluginsStore = ServiceOverviewStore<ConnectorPluginEntry[], ConnectorIssueCode>;

const REREAD_DELAY_MS = 1_000;

const storesByService = new WeakMap<IConnectorPluginsService, ConnectorPluginsStore>();

function pluginsStoreOf(
  service: IConnectorPluginsService,
  broadcast: IBroadcastService,
): ConnectorPluginsStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createServiceOverviewStore({
      broadcast,
      channel: CONNECTORS_BROADCAST_CHANNEL,
      read: readOneAtATime(service, () => void store?.refresh()),
      isUnavailable: (error) => isServiceChannelUnavailable(error, "connector-plugins"),
      report: (error) => reportConnectorFailure("list-plugins", error),
    });
    storesByService.set(service, store);
  }
  return store;
}

/**
 * 读一遍要重新核对插件文件，可能比广播的间隔还久。同步文档时会连续广播，如果每次都另起一次读取，
 * 前面的结果总被后面的请求作废，界面一直不更新；所以正在读时共用这一次，读完再补读，不漏掉中间的变化。
 */
function readOneAtATime(
  service: IConnectorPluginsService,
  reread: () => void,
): () => Promise<ConnectorPluginEntry[]> {
  let reading: Promise<ConnectorPluginEntry[]> | null = null;
  let missed = false;
  const settle = () => {
    reading = null;
    if (missed) setTimeout(reread, REREAD_DELAY_MS);
    missed = false;
  };
  return () => {
    if (reading) {
      missed = true;
      return reading;
    }
    reading = service.listPlugins();
    reading.then(settle, settle);
    return reading;
  };
}

export interface ConnectorPluginsSource {
  service: IConnectorPluginsService;
  store: ConnectorPluginsStore;
}

/** 插件装在本机：打开 SSH/WSL 工作区时也读本机服务。手机远控没有这个服务，source 为 null 或 state 为 unavailable。 */
export function useConnectorPlugins(): {
  source: ConnectorPluginsSource | null;
  state: ServiceOverviewState<ConnectorPluginEntry[], ConnectorIssueCode>;
} {
  const services = useOptionalBaseWorkspaceServices();
  const service = services?.connectorPluginsService;
  const broadcast = services?.broadcastService;
  const store = service && broadcast ? pluginsStoreOf(service, broadcast) : null;
  const state = useServiceOverviewState(store);
  return { source: service && store ? { service, store } : null, state };
}

/** 卡片对应的那一项插件；内置连接器和还没读到时为 null。 */
export function usePluginConnector(connectorId: string): ConnectorPluginEntry | null {
  const { state } = useConnectorPlugins();
  return state.overview?.find((entry) => entry.id === connectorId) ?? null;
}
