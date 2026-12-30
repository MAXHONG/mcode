// 把源码和辅助库打包成 plugin/dist/connector.mjs。plugin/ 就是完整的插件目录，其余文件都在里面。
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL(".", import.meta.url));
const shared = fileURLToPath(new URL("../../packages/shared/src", import.meta.url));

await rm(`${root}plugin/dist`, { recursive: true, force: true });
await build({
  absWorkingDir: root,
  entryPoints: ["src/connector.ts"],
  outfile: "plugin/dist/connector.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  // 辅助库直接用仓库里的源码，不用先构建它。
  alias: {
    "@mcode-dev/connector-sdk": fileURLToPath(
      new URL("../../packages/connector-sdk/src/index.ts", import.meta.url),
    ),
    "@mcode/shared/connector-protocol": `${shared}/connector-protocol/index.ts`,
    "@mcode/shared/library": `${shared}/library/index.ts`,
  },
});
