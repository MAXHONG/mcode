/**
 * library-ui 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const libraryUiModule = {
  id: "library-ui",
  requires: [
    "library-shared",
    "library-service",
    "library-answers",
    "company-sites-ui",
    "connectors-ui",
    "panel-kit",
    "services",
    "shared",
    "ui",
  ],
  provides: ["library-ui"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
