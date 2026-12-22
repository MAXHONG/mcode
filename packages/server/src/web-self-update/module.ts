/**
 * web-self-update 模块清单（architecture-governance managed 模块）。
 * 层：contract（contract.ts）、domain（releaseManifest.ts）、adapters（webSelfUpdateRoutes.ts、index.ts）。
 * 修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const webSelfUpdateModule = {
  id: "web-self-update",
  requires: ["shared", "update-signature"],
  provides: ["web-self-update-routes"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
