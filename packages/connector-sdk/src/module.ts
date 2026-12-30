/**
 * connector-sdk 模块清单（architecture-governance managed 模块）。
 * 给仓库外的开发者写连接器用：辅助库 `@mcode-dev/connector-sdk` 和检查命令。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const connectorSdkModule = {
  id: "connector-sdk",
  requires: ["connector-protocol", "connectors-shared", "library-shared"],
  provides: ["connector-sdk"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
