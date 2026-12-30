import { useConnectorsOverview } from "../connectorsOverviewStore.js";
import type { PluginConnectorStage } from "../contract.js";
import { useConnectorPlugins } from "./connectorPluginsStore.js";
import { awaitsDecision } from "./pluginConnectorView.js";

/** 一个插件里有几个连接器时，先说需要用户处理的。没有读到状态、插件停用时 stage 为 null。 */
export function usePluginConnectorStage(pluginId: string): {
  stage: PluginConnectorStage | null;
  /** 用这个插件登录的账号数量。 */
  accounts: number;
} {
  const plugins = useConnectorPlugins().state.overview ?? [];
  const { overview } = useConnectorsOverview().state;
  const entries = plugins.filter((entry) => entry.pluginId === pluginId);
  const accounts =
    overview?.accounts.filter(({ connectorId }) => connectorId.startsWith(`${pluginId}/`)).length ??
    0;
  const allowed = entries.some(({ state }) => state === "allowed");
  if (entries.length === 0) return { stage: null, accounts };
  if (entries.some((entry) => awaitsDecision(entry) || entry.state === "declined"))
    return { stage: "review", accounts };
  if (!allowed) return { stage: "stopped", accounts };
  return { stage: accounts > 0 ? "ready" : "signIn", accounts };
}
