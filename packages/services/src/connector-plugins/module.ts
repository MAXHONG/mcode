/**
 * connector-plugins 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const connectorPluginsModule = {
  id: "connector-plugins",
  requires: [
    "connector-protocol",
    "connectors-shared",
    "connectors-service",
    "extension-host-protocol",
    "library-shared",
    "library-service",
    "plugin-marketplace-signature",
    "services",
    "shared",
  ],
  provides: ["connector-plugins"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
