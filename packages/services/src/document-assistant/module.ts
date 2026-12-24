/**
 * document-assistant 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const documentAssistantModule = {
  id: "document-assistant",
  requires: [
    "connectors-service",
    "connectors-shared",
    "document-assistant-shared",
    "library-parse",
    "library-service",
    "library-shared",
    "private-model",
    "services",
    "shared",
    "sqlite-migrations",
  ],
  provides: ["document-assistant"],
  publicEntrypoints: ["index.ts", "contract.ts", "documentsContract.ts"],
} as const;
