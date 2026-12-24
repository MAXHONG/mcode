#!/usr/bin/env node
// 打包时运行：放进包里的命令行程序必须认识每一个私有用途。
// 缺了说明放进去的是旧文件。旧程序会把带公司内容的请求当成普通请求写进诊断目录，导出日志和反馈包都会带上。
import { readFile } from "node:fs/promises";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { PRIVATE_QUERY_SOURCES } from "../packages/shared/src/private-model-request/contract.ts";

export async function assertPrivateQuerySources(bundlePath) {
  const bundle = await readFile(bundlePath, "utf8");
  const missing = Object.values(PRIVATE_QUERY_SOURCES).filter(
    (source) => !["'", '"', "`"].some((quote) => bundle.includes(`${quote}${source}${quote}`)),
  );
  if (missing.length === 0) return;
  throw new Error(
    `包里的命令行程序不认识这些私有用途：${missing.join("、")}。它是旧的，请重新构建（pnpm prepare:desktop-runtime）：${bundlePath}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [bundlePath] = process.argv.slice(2);
  if (!bundlePath)
    throw new Error("用法：node scripts/assert-private-query-sources.mjs <mcode.cjs>");
  await assertPrivateQuerySources(bundlePath);
  console.log(`[private-query-sources] ok: ${bundlePath}`);
}
