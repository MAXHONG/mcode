/**
 * 更新清单签名校验（Ed25519）。规则见 docs/update-signing.md。
 *
 * 为什么需要：更新清单和安装包都放在官网存储（Cloudflare R2）里，清单中的 SHA-512 / SHA-256
 * 只能发现传输损坏。拿到存储写权限的人可以同时替换安装包和清单里的哈希，客户端无法察觉。
 * 签名私钥不在存储里，所以这种替换会在客户端校验签名时被拒绝。
 *
 * 插件市场清单（../plugin-marketplace-signature）用同一对公钥和 checkSignature，只是签名内容的前缀不同。
 *
 * 桌面主进程、Web 服务端、发行包启动器和发版签名工具共用这一个文件。启动器没有依赖也不能加载
 * TypeScript，由 scripts/build-mcode.mjs 去掉类型后写成 bin/update-signature.mjs。因此本文件只能
 * 引用 Node 内置模块，并且只使用可直接擦除的类型语法。
 */
import { createPublicKey, verify } from "node:crypto";

/**
 * 客户端信任的更新签名公钥：Ed25519 公钥（SPKI DER）的 base64，日常密钥在前、备用密钥在后。
 * 公钥可以公开；私钥由维护者保管，绝不写入仓库。
 *
 * 列表为空表示尚未启用签名：客户端沿用 HTTPS + 哈希校验。一旦写入公钥，官方更新源的清单
 * 必须带有效签名，缺失或无效都拒绝更新。
 */
export const TRUSTED_UPDATE_PUBLIC_KEYS: readonly string[] = Object.freeze([
  "MCowBQYDK2VwAyEAA9BG9Yb0RVt8SglPfemDhPDCgC/OKWLmQ0d8gsmh/hI=",
  "MCowBQYDK2VwAyEAqpaDcB0Tek0vWwkAhUWHT5GflUfh7IFq3c1t2DMIhWg=",
]);

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

/** latest.json 中决定安装内容的字段，均已通过格式校验。 */
export interface SignedReleaseFields {
  version: string;
  tarball: string;
  sha256: string;
}

/** Ed25519 签名固定 64 字节，base64 恒为 86 个字符加 "=="。 */
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/u;
const SIGNATURE_LINE = /(^|\n)# mcode-signature: ([A-Za-z0-9+/]{86}==)\n?$/u;

/**
 * 拆出 latest*.yml 末尾的签名行。签名放在 YAML 注释里：旧版客户端的解析器会忽略它，
 * 并且签名与清单是同一个对象，切换版本时不会读到新清单配旧签名。
 */
export function splitUpdateManifest(text: string): { body: string; signature: string | null } {
  const match = SIGNATURE_LINE.exec(text);
  if (!match) return { body: text, signature: null };
  return {
    body: text.slice(0, match.index + (match[1] ?? "").length),
    signature: match[2] ?? null,
  };
}

export function joinUpdateManifest(body: string, signature: string): string {
  return `${body}# mcode-signature: ${signature}\n`;
}

/** latest*.yml 的待签名内容。包含文件名，避免把一个平台的清单换成另一个平台的已签名清单。 */
export function updateManifestPayload(fileName: string, body: string): Buffer {
  return Buffer.from(`mcode-update-manifest-v1\n${fileName}\n${body}`, "utf8");
}

/**
 * latest.json 的待签名内容。JSON 没有注释，签名是独立字段，因此只签决定安装内容的三个字段；
 * 它们都已通过格式校验，不含换行。
 */
export function releaseManifestPayload(manifest: SignedReleaseFields): Buffer {
  const { version, tarball, sha256 } = manifest;
  return Buffer.from(`mcode-release-manifest-v1\n${version}\n${tarball}\n${sha256}\n`, "utf8");
}

/**
 * latest.json 里更新要点的待签名内容。已安装的客户端只按上面三个字段验签，要点不能并入同一个签名，
 * 因此单独签名。包含版本号，避免把旧版本的要点配到新版本上。
 */
export function releaseNotesPayload(version: string, notes: string): Buffer {
  return Buffer.from(`mcode-release-notes-v1\n${version}\n${notes}`, "utf8");
}

/** subject 只用在失败原因里，说明是哪一种清单的签名。 */
export function checkSignature(
  payload: Buffer,
  signature: unknown,
  trustedKeys: readonly string[],
  subject = "update",
): SignatureCheck {
  if (trustedKeys.length === 0) return { ok: true };
  if (signature === null || signature === undefined) {
    return { ok: false, reason: `missing ${subject} signature` };
  }
  if (typeof signature !== "string" || !SIGNATURE.test(signature)) {
    return { ok: false, reason: `malformed ${subject} signature` };
  }
  const bytes = Buffer.from(signature, "base64");
  const trusted = trustedKeys.some((spki) =>
    verify(
      null,
      payload,
      createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" }),
      bytes,
    ),
  );
  return trusted
    ? { ok: true }
    : { ok: false, reason: `${subject} signature does not match any trusted key` };
}

/** 校验桌面端 latest*.yml。必须在解析 YAML 之前对原文调用。 */
export function checkUpdateManifestSignature(
  fileName: string,
  text: string,
  trustedKeys: readonly string[] = TRUSTED_UPDATE_PUBLIC_KEYS,
): SignatureCheck {
  const { body, signature } = splitUpdateManifest(text);
  return checkSignature(updateManifestPayload(fileName, body), signature, trustedKeys);
}

/**
 * 官方更新源：官网与官方仓库的 GitHub Releases。用户用 MCODE_DIST_BASE_URL 指定的自建源
 * 由部署者自己构建和负责，没有官方私钥，不要求签名。
 */
export function isOfficialUpdateBase(base: string): boolean {
  if (!URL.canParse(base)) return false;
  const url = new URL(base);
  return (
    url.hostname === "mcode.hjh.im" ||
    (url.hostname === "github.com" && url.pathname.toLowerCase().startsWith("/maxhong/mcode/"))
  );
}

/**
 * 校验命令行 / Web 发行包的 latest.json。
 * base 是清单所在的更新源，signature 是 latest.json 的 signature 字段。
 */
export function checkReleaseManifestSignature(
  base: string,
  manifest: SignedReleaseFields,
  signature: unknown,
  trustedKeys: readonly string[] = TRUSTED_UPDATE_PUBLIC_KEYS,
): SignatureCheck {
  if (!isOfficialUpdateBase(base)) return { ok: true };
  return checkSignature(releaseManifestPayload(manifest), signature, trustedKeys);
}

/** 校验 latest.json 的更新要点。要点只用于展示，校验不通过时调用方不显示，不能因此停止更新。 */
export function checkReleaseNotesSignature(
  base: string,
  version: string,
  notes: string,
  signature: unknown,
  trustedKeys: readonly string[] = TRUSTED_UPDATE_PUBLIC_KEYS,
): SignatureCheck {
  if (!isOfficialUpdateBase(base)) return { ok: true };
  return checkSignature(releaseNotesPayload(version, notes), signature, trustedKeys);
}
