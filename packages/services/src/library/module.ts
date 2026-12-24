/**
 * library-service 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const libraryServiceModule = {
  id: "library-service",
  requires: [
    "library-shared",
    "library-parse",
    "private-model",
    "services",
    "shared",
    "sqlite-migrations",
  ],
  provides: ["library-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "catalog.ts", "remote.ts", "tableQuery.ts"],
} as const;
