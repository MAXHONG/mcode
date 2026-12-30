import { defineConfig } from "tsup";

// 协议类型和版本号从 packages/shared 的源码内联进来，产物不引用仓库里的其他包，也没有运行时依赖。
const paths = {
  "@mcode/shared/connector-protocol": ["../shared/src/connector-protocol/index.ts"],
  "@mcode/shared/connectors": ["../shared/src/connectors/contract.ts"],
  "@mcode/shared/library": ["../shared/src/library/index.ts"],
};

export default defineConfig({
  entry: { index: "src/index.ts", check: "src/check/main.ts" },
  format: ["esm"],
  outDir: "dist",
  outExtension: () => ({ js: ".mjs" }),
  target: "node24",
  platform: "node",
  clean: true,
  // 辅助库要能整份复制走，两个入口各自完整，不拆公共 chunk。
  splitting: false,
  noExternal: [/^@mcode\//],
  dts: {
    entry: { index: "src/index.ts" },
    resolve: [/^@mcode\//],
    compilerOptions: {
      // tsup 内部会设 baseUrl，TypeScript 6 对它报弃用。
      ignoreDeprecations: "6.0",
      composite: false,
      declarationMap: false,
      // 被内联的源码在 packages/shared 下，rootDir 放到仓库的 packages。
      rootDir: "..",
      paths,
    },
  },
});
