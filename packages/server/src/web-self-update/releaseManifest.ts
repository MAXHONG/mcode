/**
 * Linux Web 在线升级的 manifest 规则（纯函数，无 IO）。
 *
 * 修复原因（2026-12-10）：旧实现用 split(".") + parseInt 比较版本，`4.3.0-beta.1` 被判为大于 `4.3.0`，
 * `rc.2` 与 `rc.10` 的顺序也错；tarball 只检查不含 "/"。规则必须与发行包启动器
 * scripts/mcode-distribution/self-update.mjs 完全一致（启动器是零依赖脚本，不能 import 本文件），
 * scripts/mcode-distribution.test.mjs 对两侧跑同一组用例。
 */
import {
  checkReleaseManifestSignature,
  checkReleaseNotesSignature,
} from "@mcode/shared/update-signature";
import type { ReleaseManifest, ReleaseManifestCheck } from "./contract.js";

const MAX_VERSION_LENGTH = 64;
const SEMVER_IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const STRICT_SEMVER = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${SEMVER_IDENTIFIER}(?:\\.${SEMVER_IDENTIFIER})*))?$`,
  "u",
);
const NUMERIC_IDENTIFIER = /^\d+$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;

interface ParsedSemver {
  core: [string, string, string];
  prerelease: string[];
}

function parseStrictSemver(value: unknown): ParsedSemver | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VERSION_LENGTH) {
    return null;
  }
  const match = STRICT_SEMVER.exec(value);
  if (!match) return null;
  return {
    core: [match[1] ?? "0", match[2] ?? "0", match[3] ?? "0"],
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** 严格 SemVer：MAJOR.MINOR.PATCH[-PRERELEASE]，无前导零、无构建元数据，最长 64 字符。 */
export function isStrictSemver(value: unknown): value is string {
  return parseStrictSemver(value) !== null;
}

// 数字标识符不含前导零，先比长度再按字典序即可得到数值大小，避免大数精度问题。
function compareNumericIdentifier(a: string, b: string): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePrereleaseIdentifier(a: string, b: string): number {
  const aNumeric = NUMERIC_IDENTIFIER.test(a);
  const bNumeric = NUMERIC_IDENTIFIER.test(b);
  if (aNumeric && bNumeric) return compareNumericIdentifier(a, b);
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** SemVer 2.0.0 §11 优先级比较；返回 -1 / 0 / 1，任一侧不是严格 SemVer 时返回 NaN。 */
export function compareSemver(a: string, b: string): number {
  const left = parseStrictSemver(a);
  const right = parseStrictSemver(b);
  if (!left || !right) return Number.NaN;
  for (let index = 0; index < 3; index += 1) {
    const diff = compareNumericIdentifier(left.core[index] ?? "0", right.core[index] ?? "0");
    if (diff !== 0) return diff;
  }
  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 || rightPre.length === 0) {
    if (leftPre.length === rightPre.length) return 0;
    return leftPre.length === 0 ? 1 : -1;
  }
  const shared = Math.min(leftPre.length, rightPre.length);
  for (let index = 0; index < shared; index += 1) {
    const diff = comparePrereleaseIdentifier(leftPre[index] ?? "", rightPre[index] ?? "");
    if (diff !== 0) return diff;
  }
  if (leftPre.length === rightPre.length) return 0;
  return leftPre.length < rightPre.length ? -1 : 1;
}

/** candidate 是否严格高于当前版本（当前版本允许前导 v）。无法比较时视为不是新版本。 */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current.trim().replace(/^v/iu, "")) > 0;
}

export function expectedTarballName(version: string): string {
  return `mcode-${version}.tar.gz`;
}

function describeValue(value: unknown): string {
  const text = typeof value === "string" ? JSON.stringify(value) : String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** 校验 latest.json：version 为严格 SemVer，tarball 必须恰好是 mcode-<version>.tar.gz，sha256 必填。 */
export function validateReleaseManifest(raw: unknown): ReleaseManifestCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "manifest is not a JSON object" };
  }
  const data = raw as { version?: unknown; tarball?: unknown; sha256?: unknown };
  const version = typeof data.version === "string" ? data.version.trim() : "";
  if (!isStrictSemver(version)) {
    return {
      ok: false,
      reason: `invalid version ${describeValue(data.version)} (strict SemVer required)`,
    };
  }
  const tarball = typeof data.tarball === "string" ? data.tarball.trim() : "";
  if (tarball !== expectedTarballName(version)) {
    return {
      ok: false,
      reason: `invalid tarball ${describeValue(data.tarball)} (expected ${expectedTarballName(version)})`,
    };
  }
  const sha256 = typeof data.sha256 === "string" ? data.sha256.trim().toLowerCase() : "";
  if (!SHA256_HEX.test(sha256)) {
    return { ok: false, reason: "missing or invalid sha256 (64 hexadecimal characters required)" };
  }
  const manifest: ReleaseManifest = { version, tarball, sha256 };
  return { ok: true, manifest };
}

/** 准入一个更新源返回的 latest.json：格式校验之后，官方更新源还必须通过签名校验。 */
export function admitReleaseManifest(
  base: string,
  raw: unknown,
  trustedKeys?: readonly string[],
): ReleaseManifestCheck {
  const checked = validateReleaseManifest(raw);
  if (!checked.ok) return checked;
  const { signature } = raw as { signature?: unknown };
  const signed = checkReleaseManifestSignature(base, checked.manifest, signature, trustedKeys);
  return signed.ok ? checked : signed;
}

/**
 * 读取已准入清单里的更新要点（Markdown），用于在更新按钮上展示。
 * 没有要点、格式不对或签名无效都返回 undefined：要点缺失不能妨碍更新，来历不明的文字也不能展示。
 */
export function readReleaseNotes(
  base: string,
  raw: unknown,
  version: string,
  trustedKeys?: readonly string[],
): string | undefined {
  const { releaseNotes, releaseNotesSignature } = raw as {
    releaseNotes?: unknown;
    releaseNotesSignature?: unknown;
  };
  if (typeof releaseNotes !== "string" || !releaseNotes.trim()) return undefined;
  const signed = checkReleaseNotesSignature(
    base,
    version,
    releaseNotes,
    releaseNotesSignature,
    trustedKeys,
  );
  return signed.ok ? releaseNotes : undefined;
}

export function normalizeUpdateBaseUrl(base: string): string {
  return base.trim().replace(/\/+$/u, "");
}

/** 与 install.sh 一致的布局判定：扁平布局直接取 <base>/<tarball>。 */
export function isFlatReleaseBase(base: string): boolean {
  const normalized = normalizeUpdateBaseUrl(base);
  return (
    normalized.includes("/releases/download/") ||
    normalized.endsWith("/releases/latest/download") ||
    normalized.endsWith("/download/latest")
  );
}

export function resolveArchiveUrl(base: string, manifest: ReleaseManifest): string {
  const normalized = normalizeUpdateBaseUrl(base);
  return isFlatReleaseBase(normalized)
    ? `${normalized}/${manifest.tarball}`
    : `${normalized}/releases/${manifest.version}/${manifest.tarball}`;
}
