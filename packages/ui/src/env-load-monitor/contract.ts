/**
 * env-load-monitor 对外契约：侧栏底部实时环境负载条的入参。
 */
export interface WorkspaceEnvironmentLoadBarProps {
  /** 当前工作区是否为远程工作区（决定「本机 / 远程主机」等标签）。 */
  isRemote: boolean;
  /** 工作区身份（远程工作区的 identity）；与 workspacePath 一起作为重新探测的键。 */
  workspaceIdentity?: string;
  /** 工作区路径；workspaceIdentity 为空时作为探测键。 */
  workspacePath?: string;
}
