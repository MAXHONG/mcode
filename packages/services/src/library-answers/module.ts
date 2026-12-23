/**
 * library-answers 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const libraryAnswersModule = {
  id: "library-answers",
  requires: [
    "library-shared",
    "library-service",
    "private-model",
    "services",
    "shared",
    "sqlite-migrations",
  ],
  provides: ["library-answers"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
