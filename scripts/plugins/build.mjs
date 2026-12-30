#!/usr/bin/env node
/**
 * 构建并检查 connector-plugins/ 里的全部插件，把上架的打成 zip。不需要密钥，也不联网。
 * 规则见 docs/plugins/connector-marketplace-publishing.md。
 *
 *   node scripts/plugins/build.mjs [--out dist/plugins]
 *
 * 输出：<out>/packages/<name>/<version>/plugin.zip 和 SHA256SUMS.txt，由 publish.mjs 发布。
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { sha256Hex } from "../ci/r2-client.mjs";
import { runCommand } from "../spawn-command.mjs";
import { readBundleImports } from "./bundle-imports.mjs";
import { parseCatalog } from "./marketplace.mjs";
import { checkPluginFiles, readPluginDirectory } from "./plugin-files.mjs";
import { createZip } from "./zip.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const declarationCheck = fileURLToPath(new URL("./check-declarations.mts", import.meta.url));

async function buildPlugin(sourceDir, name) {
  runCommand("pnpm", ["run", "build"], { cwd: join(sourceDir, name) });
  const pluginDir = join(sourceDir, name, "plugin");
  const files = await readPluginDirectory(pluginDir);
  const plugin = checkPluginFiles(name, files);
  runCommand(process.execPath, ["--import", "tsx", declarationCheck, pluginDir, name], {
    cwd: repoRoot,
  });
  for (const entry of plugin.entries) {
    runCommand(process.execPath, ["--check", join(pluginDir, entry)]);
    const builtins = readBundleImports(entry, files.get(entry).toString("utf8"));
    console.log(`  ${entry} 用到的 Node 模块：${builtins.join(", ") || "无"}`);
  }
  const zip = createZip(new Map([...files].map(([path, data]) => [`${name}/${path}`, data])));
  return { name, version: plugin.version, zip };
}

export async function buildPlugins({ sourceDir, outDir }) {
  const catalog = parseCatalog(await readFile(join(sourceDir, "catalog.json"), "utf8"));
  const names = (await readdir(sourceDir, { withFileTypes: true }))
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(sourceDir, entry.name, "package.json")),
    )
    .map((entry) => entry.name)
    .sort();
  const missing = Object.keys(catalog.plugins).filter((name) => !names.includes(name));
  if (missing.length > 0) throw new Error(`catalog.json 里的 ${missing.join(", ")} 没有源码目录`);

  await rm(join(outDir, "packages"), { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const checksums = [];
  for (const name of names) {
    console.log(`${name}`);
    const { version, zip } = await buildPlugin(sourceDir, name).catch((error) => {
      throw new Error(`${name}：${error.message}`, { cause: error });
    });
    if (!Object.hasOwn(catalog.plugins, name)) {
      console.log(`  ${version} 检查通过；没有写进 catalog.json，不上架`);
      continue;
    }
    const path = `packages/${name}/${version}/plugin.zip`;
    await mkdir(join(outDir, "packages", name, version), { recursive: true });
    await writeFile(join(outDir, path), zip);
    checksums.push(`${sha256Hex(zip)}  ${path}\n`);
    console.log(`  ${checksums.at(-1).trimEnd()}（${zip.length} 字节）`);
  }
  // 全部下架时没有任何包，也要留下一个文件，工作流才能把结果交给发布任务。
  await writeFile(join(outDir, "SHA256SUMS.txt"), checksums.join(""));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: { out: { type: "string", default: join(repoRoot, "dist/plugins") } },
  });
  try {
    await buildPlugins({ sourceDir: join(repoRoot, "connector-plugins"), outDir: values.out });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
