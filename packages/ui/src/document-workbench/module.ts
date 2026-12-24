/**
 * document-workbench-ui 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const documentWorkbenchUiModule = {
  id: "document-workbench-ui",
  requires: [
    "connectors-service",
    "connectors-shared",
    "connectors-ui",
    "document-assistant",
    "document-assistant-shared",
    "library-service",
    "library-shared",
    "library-ui",
    "panel-kit",
    "services",
    "shared",
    "side-pane-full-view",
    "ui",
  ],
  provides: ["document-workbench-ui"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
