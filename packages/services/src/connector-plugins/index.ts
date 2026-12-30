import { join } from "node:path";
import type { Locale } from "@mcode/shared";
import { CONNECTORS_BROADCAST_CHANNEL } from "#src/connectors/contract.js";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import type { IPluginManagementService } from "#src/plugins/pluginManagement.js";
import { ApprovalStore } from "./approvals.js";
import type { IConnectorPluginsService } from "./contract.js";
import { PluginInventory } from "./inventory.js";
import { createConnectorPluginsService } from "./pluginsService.js";
import type { PluginConnectorRuntime, PluginConnectorSource } from "./ports.js";
import { type ConnectorPluginsTimings, DEFAULT_TIMINGS, InventoryWatcher } from "./watcher.js";

export type { PluginConnectorSource, PluginConnectorSourceEntry } from "./ports.js";
export { createPluginConnectorRuntime } from "./runtime/createRuntime.js";

export interface ConnectorPluginsDependencies {
  /** 归这里管：dispose 时一起停掉。 */
  runtime: PluginConnectorRuntime;
  pluginManagement: Pick<IPluginManagementService, "listPlugins" | "updatePluginMarketplace">;
  /** 还有账号的连接器 id，包括已经退出登录的，不包括移除了的。 */
  connectorsInUse(): Promise<ReadonlySet<string>>;
  /** 界面现在的语言，用来选停用原因等说明。 */
  locale(): Promise<Locale>;
  broadcast(channel: string): void;
  logger?: ServiceLogger;
  /** 只给测试缩短等待。 */
  timings?: Partial<ConnectorPluginsTimings>;
}

export interface ConnectorPlugins {
  /** 给 connectors-service。插件管理每次改动成功后，装配方调用 source.refresh()。 */
  source: PluginConnectorSource;
  service: IConnectorPluginsService;
  /** 停下定时器和全部第三方进程。 */
  dispose(): Promise<void>;
}

/** 装配插件连接器，并开始在后台读取。没有插件声明连接器时不启动 CLI，不建任何文件。 */
export function createConnectorPlugins(deps: ConnectorPluginsDependencies): ConnectorPlugins {
  const logger = deps.logger ?? createServiceLogger("connector-plugins");
  const inventory = new PluginInventory({
    runtime: deps.runtime,
    pluginManagement: deps.pluginManagement,
    approvals: new ApprovalStore(
      () => join(getMcodeDataRootDir(), "connector-plugins", "approvals.json"),
      logger,
    ),
    connectorsInUse: () => deps.connectorsInUse(),
    onItemsChanged: () => deps.broadcast(CONNECTORS_BROADCAST_CHANNEL),
    logger,
  });
  const watcher = new InventoryWatcher(
    inventory,
    deps.pluginManagement,
    { ...DEFAULT_TIMINGS, ...deps.timings },
    logger,
  );
  const dispose = async () => {
    watcher.close();
    await inventory.dispose();
    await deps.runtime.dispose();
  };
  return {
    // source 的 dispose 和整体的是同一件事，核心和装配方哪边先关都行。
    source: {
      entries: () => inventory.entries(),
      former: () => inventory.former(),
      onChange: (listener) => inventory.onChange(listener),
      refresh: () => inventory.refresh(),
      dispose,
    },
    service: createConnectorPluginsService({ inventory, locale: deps.locale, logger }),
    dispose,
  };
}
