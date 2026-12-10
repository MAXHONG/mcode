/**
 * env-load-monitor 标准调用示例：按工作区身份构造负载条入参。
 */
import type { WorkspaceEnvironmentLoadBarProps } from "./contract.js";

export function exampleEnvLoadBarProps(input: {
  workspacePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}): WorkspaceEnvironmentLoadBarProps {
  return {
    isRemote: Boolean(input.remoteSessionId),
    ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
    ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
  };
}
