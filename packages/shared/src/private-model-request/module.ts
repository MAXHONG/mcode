/**
 * private-model-request 模块清单（architecture-governance managed 模块）。
 * 层：contract。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const privateModelRequestModule = {
  id: "private-model-request",
  requires: [],
  provides: ["private-model-request"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
