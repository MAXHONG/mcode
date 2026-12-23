/**
 * inbox-service 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const inboxServiceModule = {
  id: "inbox-service",
  requires: [
    "inbox-shared",
    "connectors-shared",
    "connectors-service",
    "library-shared",
    "library-answers",
    "private-model",
    "private-model-request",
    "services",
    "shared",
    "sqlite-migrations",
  ],
  provides: ["inbox-service"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "settingsContract.ts",
    "agentsContract.ts",
    "mobileScope.ts",
  ],
} as const;
