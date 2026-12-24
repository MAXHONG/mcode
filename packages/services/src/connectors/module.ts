/**
 * connectors-service 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const connectorsServiceModule = {
  id: "connectors-service",
  requires: [
    "connectors-shared",
    "document-assistant-shared",
    "library-parse",
    "library-shared",
    "library-service",
    "services",
    "shared",
    "sqlite-migrations",
  ],
  provides: ["connectors-service"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "driver.ts",
    "driverKit.ts",
    "editing.ts",
    "editingData.ts",
    "gridRows.ts",
    "messages.ts",
  ],
} as const;
