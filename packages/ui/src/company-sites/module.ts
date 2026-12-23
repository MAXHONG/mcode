/**
 * company-sites-ui 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const companySitesUiModule = {
  id: "company-sites-ui",
  requires: ["panel-kit", "plugin-ui", "shared", "ui"],
  provides: ["company-sites-ui"],
  publicEntrypoints: ["index.ts", "contract.ts", "links.ts"],
} as const;
