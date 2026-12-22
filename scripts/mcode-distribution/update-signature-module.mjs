import { readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const source = new URL("../../packages/shared/src/update-signature/index.ts", import.meta.url);

/** 生成发行包的 bin/update-signature.mjs：启动器零依赖，不能加载 TypeScript，这里只去掉类型。 */
export async function writeUpdateSignatureModule(target) {
  await writeFile(target, stripTypeScriptTypes(await readFile(source, "utf8")));
}
