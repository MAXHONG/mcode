/**
 * desktop-linux-update-installer 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const desktopLinuxUpdateInstallerModule = {
  id: "desktop-linux-update-installer",
  requires: ["shared"],
  provides: ["desktop-linux-update-installer"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
