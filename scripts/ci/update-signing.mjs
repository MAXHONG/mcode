#!/usr/bin/env node
/**
 * 更新清单签名工具。规则、密钥保管与轮换见 docs/update-signing.md。
 *
 *   node scripts/ci/update-signing.mjs generate <目录>   在维护者本机生成日常与备用两把密钥
 *   node scripts/ci/update-signing.mjs sign <发布目录>    给 latest*.yml 与 latest.json 签名并复核
 *   node scripts/ci/update-signing.mjs verify <目录>      用客户端内置的公钥校验清单
 *   node scripts/ci/update-signing.mjs check              确认私钥与客户端内置的公钥配对，不签名
 *
 * sign 和 check 从环境变量 MCODE_UPDATE_SIGNING_KEY 读取私钥（PEM）。发版任务只 checkout、不安装依赖，
 * 这里只使用 Node 内置模块；任何输出和错误信息都不包含私钥。
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_UPDATE_BASE_URLS,
  admitReleaseManifest,
} from "../mcode-distribution/self-update.mjs";
import {
  TRUSTED_UPDATE_PUBLIC_KEYS,
  checkReleaseNotesSignature,
  checkUpdateManifestSignature,
  joinUpdateManifest,
  releaseManifestPayload,
  releaseNotesPayload,
  splitUpdateManifest,
  updateManifestPayload,
} from "../mcode-distribution/update-signature.mjs";

const KEY_FILES = [
  ["日常", "mcode-update-signing-key.pem"],
  ["备用", "mcode-update-signing-backup-key.pem"],
];

const exportPublicKey = (key) =>
  createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");

/** 读取私钥，并确认客户端信任它：用不受信任的私钥签名会让全部客户端拒绝更新。 */
export function readSigningKey(pem, trustedKeys = TRUSTED_UPDATE_PUBLIC_KEYS) {
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error("MCODE_UPDATE_SIGNING_KEY 不是有效的私钥，请粘贴 .pem 文件的完整内容。");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("MCODE_UPDATE_SIGNING_KEY 必须是 Ed25519 私钥。");
  }
  if (!trustedKeys.includes(exportPublicKey(key))) {
    throw new Error(
      "MCODE_UPDATE_SIGNING_KEY 对应的公钥不在客户端信任列表里，用它签名的更新会被全部客户端拒绝。",
    );
  }
  return key;
}

async function listManifests(dir) {
  const names = (await readdir(dir)).sort();
  return {
    desktop: names.filter((name) => /^latest.*\.ya?ml$/.test(name)),
    release: names.filter((name) => name === "latest.json"),
  };
}

/** 生成两把密钥，返回公钥（日常在前）。拒绝写进 Git 工作区，也不覆盖已有文件。 */
export async function generateKeys(outDir) {
  const target = resolve(outDir);
  for (let dir = target; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) {
      throw new Error(`不能把私钥生成在 Git 仓库里：${dir}`);
    }
    if (dirname(dir) === dir) break;
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  const existing = KEY_FILES.map(([, name]) => join(target, name)).find((path) => existsSync(path));
  if (existing) throw new Error(`密钥文件已存在，不会覆盖：${existing}`);
  const keys = [];
  for (const [label, name] of KEY_FILES) {
    const { privateKey } = generateKeyPairSync("ed25519");
    const path = join(target, name);
    await writeFile(path, privateKey.export({ type: "pkcs8", format: "pem" }), {
      flag: "wx",
      mode: 0o600,
    });
    keys.push({ label, path, publicKey: exportPublicKey(privateKey) });
  }
  return keys;
}

/** 用客户端同一套规则校验目录里的全部清单；没有清单或任一清单不通过都抛错。 */
export async function verifyManifests(dir, trustedKeys = TRUSTED_UPDATE_PUBLIC_KEYS) {
  if (trustedKeys.length === 0) throw new Error("客户端尚未内置更新签名公钥，无法校验。");
  const { desktop, release } = await listManifests(dir);
  if (desktop.length + release.length === 0) throw new Error(`没有找到更新清单：${dir}`);
  for (const name of desktop) {
    const text = await readFile(join(dir, name), "utf8");
    const checked = checkUpdateManifestSignature(name, text, trustedKeys);
    if (!checked.ok) throw new Error(`${name}: ${checked.reason}`);
  }
  for (const name of release) {
    const raw = JSON.parse(await readFile(join(dir, name), "utf8"));
    const checked = admitReleaseManifest(DEFAULT_UPDATE_BASE_URLS[0], raw, trustedKeys);
    if (!checked.ok) throw new Error(`${name}: ${checked.reason}`);
    if (raw.releaseNotes === undefined) continue;
    const notes = checkReleaseNotesSignature(
      DEFAULT_UPDATE_BASE_URLS[0],
      raw.version,
      raw.releaseNotes,
      raw.releaseNotesSignature,
      trustedKeys,
    );
    if (!notes.ok) throw new Error(`${name}: releaseNotes: ${notes.reason}`);
  }
  return [...desktop, ...release];
}

/** 签名目录里的全部清单，返回文件名。重复执行会替换旧签名，结果不变。 */
export async function signManifests(dir, pem, trustedKeys = TRUSTED_UPDATE_PUBLIC_KEYS) {
  const privateKey = readSigningKey(pem, trustedKeys);
  const { desktop, release } = await listManifests(dir);
  for (const name of desktop) {
    const path = join(dir, name);
    const text = splitUpdateManifest(await readFile(path, "utf8")).body;
    const body = text.endsWith("\n") ? text : `${text}\n`;
    const signature = sign(null, updateManifestPayload(name, body), privateKey);
    await writeFile(path, joinUpdateManifest(body, signature.toString("base64")));
  }
  for (const name of release) {
    const path = join(dir, name);
    const raw = JSON.parse(await readFile(path, "utf8"));
    // 空信任列表只做格式校验：签名前不可能已有有效签名。
    const checked = admitReleaseManifest(DEFAULT_UPDATE_BASE_URLS[0], raw, []);
    if (!checked.ok) throw new Error(`${name}: ${checked.reason}`);
    const signText = (payload) => sign(null, payload, privateKey).toString("base64");
    const signed = { ...raw, signature: signText(releaseManifestPayload(checked.manifest)) };
    if (raw.releaseNotes !== undefined) {
      signed.releaseNotesSignature = signText(
        releaseNotesPayload(checked.manifest.version, raw.releaseNotes),
      );
    }
    await writeFile(path, JSON.stringify(signed, null, 2));
  }
  return await verifyManifests(dir, trustedKeys);
}

async function main([command, dir]) {
  if (command !== "check" && !(["generate", "sign", "verify"].includes(command) && dir)) {
    console.error("Usage: update-signing.mjs <generate|sign|verify> <directory> | check");
    process.exitCode = 2;
    return;
  }
  if (command === "generate") {
    const keys = await generateKeys(dir);
    for (const { label, path } of keys) console.log(`${label}私钥：${path}`);
    console.log("\n下面是公钥，可以公开，按顺序写入 TRUSTED_UPDATE_PUBLIC_KEYS：");
    for (const { publicKey } of keys) console.log(`  "${publicKey}",`);
    console.log("\n私钥不要提交到仓库，也不要发到聊天里。下一步见 docs/update-signing.md。");
    return;
  }
  if (command === "verify") {
    console.log(`签名有效：${(await verifyManifests(dir)).join(", ")}`);
    return;
  }
  const pem = process.env.MCODE_UPDATE_SIGNING_KEY?.trim();
  if (TRUSTED_UPDATE_PUBLIC_KEYS.length === 0) {
    console.log(
      "::warning::客户端尚未内置更新签名公钥，更新清单不签名（见 docs/update-signing.md）。",
    );
    return;
  }
  if (!pem) {
    throw new Error("未配置 MCODE_UPDATE_SIGNING_KEY，未签名的更新会被客户端拒绝，停止发布。");
  }
  if (command === "check") {
    readSigningKey(pem);
    console.log("MCODE_UPDATE_SIGNING_KEY 与客户端内置的公钥配对。");
    return;
  }
  console.log(`已签名：${(await signManifests(dir, pem)).join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
