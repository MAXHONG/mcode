/**
 * library-shared 模块清单（architecture-governance managed 模块）。
 * 层：contract。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const librarySharedModule = {
  id: "library-shared",
  requires: ["private-model-request"],
  provides: ["library-shared"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
