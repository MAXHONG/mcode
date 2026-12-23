/**
 * inbox-ui 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const inboxUiModule = {
  id: "inbox-ui",
  requires: [
    "inbox-shared",
    "inbox-service",
    "company-sites-ui",
    "connectors-shared",
    "connectors-ui",
    "library-shared",
    "library-ui",
    "panel-kit",
    "services",
    "shared",
    "ui",
  ],
  provides: ["inbox-ui"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
