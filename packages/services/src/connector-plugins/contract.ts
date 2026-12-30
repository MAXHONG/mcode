import { ServiceChannels, type ConnectorPluginEntry } from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/**
 * 插件带来的连接器。变化时广播 CONNECTORS_BROADCAST_CHANNEL，和账号共用一个“请重新读取”。
 * 手机远控不提供这个服务。
 */
export interface IConnectorPluginsService {
  /** 重新读一遍已安装的插件。只列用户自己安装的，不包括项目文件夹里声明的。 */
  listPlugins(): Promise<ConnectorPluginEntry[]>;
  /** digest 是用户看到的那一份，期间变了抛 conflict。不允许时立即停止它的程序。 */
  decidePlugin(input: { id: string; digest: string; allow: boolean }): Promise<void>;
}

export const IConnectorPluginsService = createServiceDescriptor<IConnectorPluginsService>(
  ServiceChannels.ConnectorPlugins,
);
