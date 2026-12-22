// 把 v3.15.7 标签构建的旧手机页并入 dist，供 3.15.x 电脑端使用（分流规则见 src/index.ts）。
// 用法：node add-legacy-page.mjs <旧页面的 dist/remote/v4 目录>
// 两份页面同用 base=/remote/v4/，资源名带内容哈希；同名文件以新版为准，内容不同则报错，不静默覆盖。
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const legacyRoot = process.argv[2] && resolve(process.argv[2]);
if (!legacyRoot) throw new Error("用法：node add-legacy-page.mjs <旧页面的 dist/remote/v4 目录>");
const pageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/remote/v4");

const legacyIndex = await readFile(resolve(legacyRoot, "index.html"));
if (legacyIndex.equals(await readFile(resolve(pageRoot, "index.html")))) {
  throw new Error("新旧页面的 index.html 相同：传入的不是旧版本构建产物");
}

let copied = 0;
const assets = await readdir(resolve(legacyRoot, "assets"), {
  recursive: true,
  withFileTypes: true,
});
for (const entry of assets) {
  if (!entry.isFile()) continue;
  const source = resolve(entry.parentPath, entry.name);
  const target = resolve(pageRoot, relative(legacyRoot, source));
  await mkdir(dirname(target), { recursive: true });
  try {
    await copyFile(source, target, constants.COPYFILE_EXCL);
    copied += 1;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (!(await readFile(source)).equals(await readFile(target))) {
      throw new Error(`新旧页面资源同名但内容不同：${relative(legacyRoot, source)}`);
    }
  }
}
await copyFile(resolve(legacyRoot, "index.html"), resolve(pageRoot, "legacy-v3.html"));
console.log(`[remote-relay] legacy page added: legacy-v3.html + ${copied} assets`);
