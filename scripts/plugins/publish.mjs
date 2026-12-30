#!/usr/bin/env node
/**
 * 把构建好的插件发布到官网的插件市场（R2 桶 mcode-releases 的 plugins/）。步骤和恢复方法见
 * docs/plugins/connector-marketplace-publishing.md。
 *
 *   node scripts/plugins/publish.mjs --dir dist/plugins [--upload]
 *
 * 不加 --upload 只演练：校验、签名、和线上比较，说明会做什么，不写任何东西。
 * 环境变量：MCODE_UPDATE_SIGNING_KEY（和更新签名同一把私钥）与 scripts/ci/r2-client.mjs 里的 R2 令牌。
 * 只使用 Node 内置模块：这一步持有私钥和令牌，不能安装或执行第三方代码。
 *
 * 顺序保证：先上传包和图标 → 从官网逐个下载比对 → 最后换 marketplace.json。换之前失败时线上
 * 还是旧清单，任何一步失败都可以直接重跑。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createR2Client, sha256Hex, withRetry } from "../ci/r2-client.mjs";
import { readSigningKey } from "../ci/update-signing.mjs";
import { findPluginRevocation } from "../../packages/shared/src/plugin-marketplace-signature/index.ts";
import { TRUSTED_UPDATE_PUBLIC_KEYS } from "../mcode-distribution/update-signature.mjs";
import {
  MANIFEST_KEY,
  buildMarketplace,
  iconKey,
  packageKey,
  parseCatalog,
  publicUrl,
  readSignedMarketplace,
  reviewMarketplace,
  signMarketplace,
} from "./marketplace.mjs";
import { checkPluginFiles } from "./plugin-files.mjs";
import { readZip } from "./zip.mjs";

const catalogPath = new URL("../../connector-plugins/catalog.json", import.meta.url);

/** 读构建产物。构建步骤执行过第三方代码，所以这里不相信它的结论，对 zip 重新检查一遍。 */
export async function readPackages(dir, catalog) {
  const packages = [];
  const names = await readdir(join(dir, "packages")).catch((error) => {
    if (error.code === "ENOENT") return []; // 全部下架时没有这个目录
    throw error;
  });
  for (const name of names.sort()) {
    for (const version of await readdir(join(dir, "packages", name))) {
      const zip = await readFile(join(dir, "packages", name, version, "plugin.zip"));
      const files = new Map();
      for (const [path, data] of readZip(zip)) {
        if (!path.startsWith(`${name}/`)) throw new Error(`${name}：zip 的顶层目录要和插件同名`);
        files.set(path.slice(name.length + 1), data);
      }
      const plugin = checkPluginFiles(name, files);
      if (plugin.version !== version) throw new Error(`${name}：目录和清单里的版本号不同`);
      packages.push({ ...plugin, zip, sha256: sha256Hex(zip) });
    }
  }
  const built = packages.map(({ name }) => name).join();
  const listed = Object.keys(catalog.plugins).sort().join();
  if (built !== listed) throw new Error(`构建出的插件（${built}）和 catalog.json（${listed}）不同`);
  return packages;
}

async function readObject(r2, key) {
  const response = await withRetry(`GET ${key}`, () => r2.s3("GET", key));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读取 ${key} 失败：${response.status}`);
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    etag: response.headers.get("etag"),
  };
}

/**
 * 条件写入：previous 为 null 时只在对象不存在时写，否则只在它没被别人改过时写。
 * 上一次请求可能写成功了却丢了响应，重试会得到 412，所以 412 时按内容判断。
 */
async function putObject(r2, key, body, contentType, previous) {
  const conditions = previous ? { "if-match": previous.etag } : { "if-none-match": "*" };
  const response = await withRetry(`PUT ${key}`, () =>
    r2.s3("PUT", key, { body, contentType, conditions }),
  );
  if (response.status === 412) {
    if ((await readObject(r2, key))?.bytes.equals(body)) return;
    throw new Error(`${key} 刚刚被别的任务改了，没有覆盖它；确认没有其他发布在运行后重跑`);
  }
  if (!response.ok) throw new Error(`上传 ${key} 失败：${response.status}`);
}

/** 从官网下载并逐字节比对，确认用户拿到的就是上传的内容。 */
async function checkPublished(key, expected) {
  const url = publicUrl(key);
  let problem;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    if (attempt > 1) await sleep(attempt * 1000);
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(60_000),
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.status === 200 && bytes.equals(expected)) return;
      problem = response.status === 200 ? "内容不同" : `状态码 ${response.status}`;
    } catch (error) {
      problem = error.message;
    }
  }
  throw new Error(`官网 ${url} 和上传的内容不一致：${problem}`);
}

const isOlder = (version, than) => {
  const [a, b] = [version, than].map((value) => value.split(".").map(Number));
  const index = a.findIndex((part, i) => part !== b[i]);
  return index !== -1 && a[index] < b[index];
};

/** 和线上清单比较：不能丢插件、不能退版本、同一版本不能换内容。 */
function compareWithLive(live, packages, catalog) {
  const next = new Map(packages.map((plugin) => [plugin.name, plugin]));
  for (const { name, version, source } of live.document.plugins) {
    const plugin = next.get(name);
    if (!plugin) {
      if (catalog.delisted.includes(name)) continue;
      throw new Error(`线上有 ${name}，这次没有；要下架请写进 catalog.json 的 delisted`);
    }
    if (isOlder(plugin.version, version)) {
      throw new Error(`${name} 线上是 ${version}，不能退回 ${plugin.version}；请用更高的版本号`);
    }
    if (plugin.version === version && plugin.sha256 !== source.sha256) {
      throw new Error(`${name} ${version} 已经发布过，内容不能再变；请升版本号`);
    }
  }
  for (const { name, versions } of live.revocations) {
    for (const version of versions === "*" ? ["*"] : versions) {
      if (!findPluginRevocation(catalog.revoked, name, version)) {
        console.log(`::warning::${name} ${version} 将不再停用：catalog.json 里没有它了`);
      }
    }
  }
}

/** 逐个和存储里的对象比较，返回还要上传的；有冲突时在上传任何东西之前就失败。 */
async function findUploads(r2, packages) {
  const objects = packages.flatMap(({ name, version, zip, icon }) => [
    { key: packageKey(name, version), body: zip, type: "application/zip" },
    ...(icon ? [{ key: iconKey(name, version), body: icon, type: "image/png" }] : []),
  ]);
  const uploads = [];
  for (const object of objects) {
    const stored = await readObject(r2, object.key);
    if (stored && !stored.bytes.equals(object.body)) {
      throw new Error(`${object.key} 已经存在而且内容不同；同一版本不能替换，请升版本号`);
    }
    if (!stored) uploads.push(object);
    console.log(`${stored ? "=" : "+"} ${object.key}（${object.body.length} 字节）`);
  }
  return { objects, uploads };
}

/** 停用一个从没发布过的版本，多半是版本号写错了。 */
async function checkRevokedVersions(r2, catalog) {
  for (const { name, versions } of catalog.revoked) {
    for (const version of versions === "*" ? [] : versions) {
      if ((await r2.remoteSize(packageKey(name, version))) === null) {
        throw new Error(`停用名单里的 ${name} ${version} 没有发布过，检查版本号`);
      }
    }
  }
}

export async function publishMarketplace({
  dir,
  catalog,
  signingKey,
  r2,
  upload,
  trustedKeys = TRUSTED_UPDATE_PUBLIC_KEYS,
}) {
  const privateKey = readSigningKey(signingKey, trustedKeys);
  const packages = await readPackages(dir, catalog);
  const stored = await readObject(r2, MANIFEST_KEY);
  // 线上清单签名不对时停下来查原因，不能当作没有清单继续发布。
  const live = stored && readSignedMarketplace(stored.bytes.toString("utf8"), trustedKeys);
  if (live) compareWithLive(live, packages, catalog);
  else console.log("::warning::线上还没有清单，按第一次发布处理。以前发布过的话先看恢复说明。");

  const signAt = (revision) =>
    signMarketplace(buildMarketplace(catalog, packages, revision), privateKey);
  // 用线上的版次签一遍，和线上完全相同就是没有变化；换了签名钥匙时会不同，自然会重新发布。
  let text = live && live.revision >= catalog.minRevision ? signAt(live.revision) : null;
  const unchanged = text !== null && stored.bytes.equals(Buffer.from(text));
  if (!unchanged) text = signAt(Math.max((live?.revision ?? 0) + 1, catalog.minRevision));
  const { revision } = reviewMarketplace(text, catalog, trustedKeys);
  await checkRevokedVersions(r2, catalog);
  const { objects, uploads } = await findUploads(r2, packages);

  const summary = `版次 ${revision}${unchanged ? "（没有变化）" : `（线上是 ${live?.revision ?? "无"}）`}，${packages.length} 个插件，要上传 ${uploads.length} 个文件`;
  if (!upload) {
    console.log(`演练通过，没有上传任何内容。${summary}`);
    return { revision, text, uploaded: 0 };
  }
  for (const { key, body, type } of uploads) await putObject(r2, key, body, type, null);
  for (const { key, body } of objects) await checkPublished(key, body);
  const manifest = Buffer.from(text);
  if (!unchanged) await putObject(r2, MANIFEST_KEY, manifest, "application/json", stored);
  await checkPublished(MANIFEST_KEY, manifest);
  console.log(`已发布并从官网核对。${summary}`);
  return { revision, text, uploaded: uploads.length };
}

async function main() {
  const { values } = parseArgs({
    options: { dir: { type: "string" }, upload: { type: "boolean", default: false } },
  });
  if (!values.dir) throw new Error("用法：publish.mjs --dir <构建输出目录> [--upload]");
  const signingKey = process.env.MCODE_UPDATE_SIGNING_KEY?.trim();
  if (!signingKey) throw new Error("没有配置 MCODE_UPDATE_SIGNING_KEY，不能签名");
  const r2 = createR2Client();
  if (!r2) {
    throw new Error("没有配置 CLOUDFLARE_ACCOUNT_ID、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY");
  }
  const catalog = parseCatalog(await readFile(catalogPath, "utf8"));
  await publishMarketplace({ dir: values.dir, catalog, signingKey, r2, upload: values.upload });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
