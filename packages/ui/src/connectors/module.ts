/**
 * connectors-ui 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const connectorsUiModule = {
  id: "connectors-ui",
  requires: [
    "connectors-shared",
    "connectors-service",
    "company-sites-ui",
    "panel-kit",
    "services",
    "shared",
    "ui",
  ],
  provides: ["connectors-ui"],
  publicEntrypoints: ["index.ts", "contract.ts", "plugins/messages.ts"],
} as const;
