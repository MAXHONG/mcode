/**
 * env-load-monitor 模块清单（architecture-governance managed 模块）。
 * 层：app。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const envLoadMonitorModule = {
  id: "env-load-monitor",
  requires: ["rpc", "shared", "ui"],
  provides: ["workspace-environment-load-bar"],
  publicEntrypoints: ["index.ts"],
} as const;
