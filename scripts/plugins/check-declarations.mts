/**
 * 用客户端读插件声明的同一份代码检查 plugin.json：这里不通过，装到用户电脑上就是“插件有问题”。
 * 由 build.mjs 在构建后运行（依赖工作区的包，需要 tsx）。
 *
 *   node --import tsx scripts/plugins/check-declarations.mts <插件目录> <插件名>
 */
import { readDeclarations } from "../../packages/services/src/connector-plugins/declaration.js";
import { readManifest } from "../../packages/services/src/connector-plugins/packageFiles.js";

const [root = "", name = ""] = process.argv.slice(2);
for (const declaration of readDeclarations(`${name}@mcode-plugins`, await readManifest(root))) {
  if (declaration.state === "ok") {
    console.log(`  ${declaration.id} 会连接：${declaration.hosts.join(", ")}`);
    continue;
  }
  console.error(`  ${declaration.reason["zh-CN"]}`);
  process.exitCode = 1;
}
