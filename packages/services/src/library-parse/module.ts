/**
 * library-parse 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const libraryParseModule = {
  id: "library-parse",
  requires: ["library-shared", "shared"],
  provides: ["library-parse"],
  publicEntrypoints: ["index.ts", "contract.ts", "tableShape.ts", "worker.ts"],
} as const;
