import type { IPluginManagementService } from "@mcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";

/**
 * 正在管理的是不是本机的插件。连接器只在本机运行：远程主机上装、卸同一个插件，
 * 和本机的账号没有关系，不能提示去登录，更不能移除账号。
 */
export function useLocalPluginHost(service: IPluginManagementService): boolean {
  return useOptionalBaseWorkspaceServices()?.pluginManagementService === service;
}
