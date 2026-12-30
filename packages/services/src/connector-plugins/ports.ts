import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import type { ConnectorDriver } from "#src/connectors/driver.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

/** 模块内部的分工：inventory 负责“有哪些、允许了没有”，runtime 负责“怎么运行”。 */

/** 启动一个已经允许的插件连接器所需的全部信息，都是核对过的绝对真实路径。 */
export interface PluginConnectorLaunch {
  descriptor: ConnectorDescriptor;
  pluginRoot: string;
  entry: string;
  /** 每次启动进程之前调用：重算内容摘要，和允许时不一致就抛 connector-disabled。 */
  verify(): Promise<void>;
}

export interface PluginConnectorRuntime {
  /** 只建立对象，不启动进程。 */
  createDriver(launch: PluginConnectorLaunch): ConnectorDriver;
  /**
   * 停掉这个连接器的全部进程（登录中的和账号的），最多等 1.5 秒后强制结束。没有等到结果的调用按原因
   * 失败：disabled 报 connector-disabled；replaced 表示马上换上另一份内容，报 interrupted，调用的人
   * 重新来一次就会用到新的，不能当成停用了。
   */
  stop(connectorId: string, reason: "disabled" | "replaced"): Promise<void>;
  /** 退出程序时调用：等得更短，到时间直接结束，不留下没人管的进程。 */
  dispose(): Promise<void>;
}

export interface PluginConnectorRuntimeDeps {
  /** 用来运行连接器的 Node；桌面版是 Mcode 自己的程序。 */
  executable: string;
  logger?: ServiceLogger;
  now?(): number;
}

export interface PluginConnectorSourceEntry {
  descriptor: ConnectorDescriptor;
  driver: ConnectorDriver | null;
  /** false 表示插件已经卸载：核心删除它的登录信息，文档由用户决定。停用的仍是 true。 */
  installed: boolean;
}

/** 允许过、现在用不了，也没有账号的。资料库里可能还有它的文档，要能显示名字。 */
export interface FormerPluginConnector {
  title: ConnectorText;
  /** false 表示插件已经卸载；停用了、等用户重新允许的仍是 true。 */
  installed: boolean;
}

/**
 * 给 connectors-service 的来源。entries 里的 driver 为 null 表示账号还在但现在不能用，
 * 核心把它们标为“连接器已停用”。
 */
export interface PluginConnectorSource {
  entries(): ReadonlyMap<string, PluginConnectorSourceEntry>;
  /** entries 里没有的。 */
  former(): ReadonlyMap<string, FormerPluginConnector>;
  /** 哪些连接器变了。只在内容真的变了时通知。 */
  onChange(listener: (connectorIds: readonly string[]) => void): () => void;
  /** 重新读一遍已安装的插件；同时调用时合并成一次。 */
  refresh(): Promise<void>;
  dispose(): Promise<void>;
}
