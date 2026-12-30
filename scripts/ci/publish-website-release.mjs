#!/usr/bin/env node
/**
 * 把一个版本的发布产物上传到官网 R2 桶（mcode-releases），再切换 stable 指针。
 * 官网（读取这个桶的 Cloudflare Pages 站点）源码在私有仓库 MAXHONG/mcode-web；
 * 两边只通过 R2 布局对接：releases/<version>/<file> 与 channels/stable.json。
 *
 *   node scripts/ci/publish-website-release.mjs --version 3.15.5 --dir dist-release [--no-promote] [--skip-existing]
 *
 * 环境变量见 r2-client.mjs。单次 PUT 上限 5 GiB，Mcode 安装包约 120–200 MB。
 *
 * 顺序保证：先上传安装包 → 再上传 latest*.yml / latest.json → 逐个校验远端大小
 * → 最后写 channels/stable.json（切换只有这一次单对象写入）。
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createR2Client, withRetry } from "./r2-client.mjs";

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    dir: { type: "string" },
    "no-promote": { type: "boolean", default: false },
    "skip-existing": { type: "boolean", default: false },
    concurrency: { type: "string", default: "3" },
  },
});

const version = values.version?.replace(/^v/, "");
const dir = values.dir;
if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) || !dir) {
  console.error(
    "Usage: publish-website-release.mjs --version <x.y.z> --dir <directory> [--no-promote] [--skip-existing]",
  );
  process.exit(2);
}

const r2 = createR2Client();
if (!r2) {
  console.error("CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required");
  process.exit(2);
}
const { s3, remoteSize } = r2;

function contentType(name) {
  if (/\.ya?ml$/i.test(name)) return "text/yaml";
  if (/\.json$/i.test(name)) return "application/json";
  if (/\.(sh|txt|sha256)$/i.test(name)) return "text/plain";
  return "application/octet-stream";
}

const isManifest = (name) => /^latest.*\.(ya?ml|json)$/i.test(name);

async function upload(name) {
  const path = join(dir, name);
  const { size } = await stat(path);
  const key = `releases/${version}/${name}`;
  // 清单只比较大小会漏传：重新构建或重新签名后哈希、签名变了，长度却不变。
  if (values["skip-existing"] && !isManifest(name) && (await remoteSize(key)) === size) {
    console.log(`= ${key} (${size} bytes, already uploaded)`);
    return;
  }
  const body = await readFile(path);
  const response = await withRetry(`PUT ${key}`, () =>
    s3("PUT", key, { body, contentType: contentType(name) }),
  );
  if (!response.ok) {
    throw new Error(`upload ${key} failed: ${response.status} ${await response.text()}`);
  }
  console.log(`+ ${key} (${size} bytes)`);
}

const files = (await readdir(dir, { withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name)
  .filter((name) => /^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(name));

for (const required of ["latest.yml", "latest-mac.yml", "latest-linux.yml"]) {
  if (!files.includes(required)) console.warn(`warning: ${required} is missing in ${dir}`);
}

const payloads = files.filter((name) => !isManifest(name));
const manifests = files.filter(isManifest);

const limit = Math.max(1, Number.parseInt(values.concurrency, 10) || 3);
const queue = [...payloads];
await Promise.all(
  Array.from({ length: limit }, async () => {
    while (queue.length > 0) await upload(queue.shift());
  }),
);
for (const name of manifests) await upload(name);

for (const name of files) {
  const { size } = await stat(join(dir, name));
  const actual = await remoteSize(`releases/${version}/${name}`);
  if (actual !== size) throw new Error(`verify ${name}: remote size ${actual} != local ${size}`);
}
console.log(`verified ${files.length} files under releases/${version}/`);

if (values["no-promote"]) {
  console.log("skip promoting stable channel (--no-promote)");
} else {
  const pointer = JSON.stringify({ version, publishedAt: new Date().toISOString() }, null, 2);
  const response = await withRetry("PUT channels/stable.json", () =>
    s3("PUT", "channels/stable.json", { body: pointer, contentType: "application/json" }),
  );
  if (!response.ok) {
    throw new Error(`promote stable failed: ${response.status} ${await response.text()}`);
  }
  console.log(`stable channel -> ${version}`);
}
