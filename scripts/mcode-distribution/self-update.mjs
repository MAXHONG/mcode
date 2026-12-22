// Mcode 发行包自升级规则（`mcode update` 与 Web 监管进程共用；零依赖，随发行包复制为 bin/self-update.mjs）。
//
// 修复原因（2026-12-10）：
// - 旧 `mcode update` 在 latest.json 缺少 sha256 时仍会安装，也不校验 version / tarball，
//   `rm(targetDir, { recursive: true })` 直接使用未校验的 version，manifest 被篡改时可删除任意目录；
// - 版本比较用 split(".") + parseInt：`4.3.0-beta.1` 被判为大于 `4.3.0`，`rc.2` 小于 `rc.10` 的判断也错误；
// - 下载用 180 秒总超时（90MB 包要求 ≥0.5MB/s）并把整个包缓冲在内存里；旧 releases 目录从不清理。
// 服务端 packages/server/src/web-self-update 按同一规则实现，scripts/mcode-distribution.test.mjs 对两侧跑同一组用例。
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { checkReleaseManifestSignature } from "./update-signature.mjs";

const execFileAsync = promisify(execFile);

export const RESTART_FOR_UPDATE_EXIT_CODE = 75;
export const DEFAULT_UPDATE_BASE_URLS = Object.freeze([
  "https://mcode.hjh.im/download/latest",
  "https://github.com/MAXHONG/mcode/releases/latest/download",
]);
export const UPDATE_MANIFEST_TIMEOUT_MS = 10_000;
export const UPDATE_DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
export const UPDATE_DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;

const MAX_VERSION_LENGTH = 64;
const SEMVER_IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const STRICT_SEMVER = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${SEMVER_IDENTIFIER}(?:\\.${SEMVER_IDENTIFIER})*))?$`,
  "u",
);
const NUMERIC_IDENTIFIER = /^\d+$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;

/** 严格 SemVer：MAJOR.MINOR.PATCH[-PRERELEASE]，无前导零、无构建元数据，最长 64 字符。 */
export function parseStrictSemver(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_VERSION_LENGTH) {
    return null;
  }
  const match = STRICT_SEMVER.exec(value);
  if (!match) return null;
  return { core: [match[1], match[2], match[3]], prerelease: match[4] ? match[4].split(".") : [] };
}

export function isStrictSemver(value) {
  return parseStrictSemver(value) !== null;
}

// 数字标识符不含前导零，先比长度再按字典序即可得到数值大小，避免大数精度问题。
function compareNumericIdentifier(a, b) {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePrereleaseIdentifier(a, b) {
  const aNumeric = NUMERIC_IDENTIFIER.test(a);
  const bNumeric = NUMERIC_IDENTIFIER.test(b);
  if (aNumeric && bNumeric) return compareNumericIdentifier(a, b);
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * SemVer 2.0.0 §11 优先级比较；返回 -1 / 0 / 1，任一侧不是严格 SemVer 时返回 NaN。
 */
export function compareSemver(a, b) {
  const left = parseStrictSemver(a);
  const right = parseStrictSemver(b);
  if (!left || !right) return Number.NaN;
  for (let index = 0; index < 3; index += 1) {
    const diff = compareNumericIdentifier(left.core[index], right.core[index]);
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
    const diff = comparePrereleaseIdentifier(leftPre[index], rightPre[index]);
    if (diff !== 0) return diff;
  }
  if (leftPre.length === rightPre.length) return 0;
  return leftPre.length < rightPre.length ? -1 : 1;
}

/** candidate 是否严格高于当前版本（当前版本允许前导 v）。无法比较时视为不是新版本。 */
export function isNewerVersion(candidate, current) {
  const normalizedCurrent = String(current ?? "")
    .trim()
    .replace(/^v/iu, "");
  return compareSemver(candidate, normalizedCurrent) > 0;
}

export function expectedTarballName(version) {
  return `mcode-${version}.tar.gz`;
}

function describeValue(value) {
  const text = typeof value === "string" ? JSON.stringify(value) : String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * 校验 latest.json：version 为严格 SemVer，tarball 必须恰好是 mcode-<version>.tar.gz，sha256 必填。
 */
export function validateReleaseManifest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "manifest is not a JSON object" };
  }
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!isStrictSemver(version)) {
    return {
      ok: false,
      reason: `invalid version ${describeValue(raw.version)} (strict SemVer required)`,
    };
  }
  const tarball = typeof raw.tarball === "string" ? raw.tarball.trim() : "";
  if (tarball !== expectedTarballName(version)) {
    return {
      ok: false,
      reason: `invalid tarball ${describeValue(raw.tarball)} (expected ${expectedTarballName(version)})`,
    };
  }
  const sha256 = typeof raw.sha256 === "string" ? raw.sha256.trim().toLowerCase() : "";
  if (!SHA256_HEX.test(sha256)) {
    return { ok: false, reason: "missing or invalid sha256 (64 hexadecimal characters required)" };
  }
  return { ok: true, manifest: { version, tarball, sha256 } };
}

/** 准入一个更新源返回的 latest.json：格式校验之后，官方更新源还必须通过签名校验。 */
export function admitReleaseManifest(base, raw, trustedKeys) {
  const checked = validateReleaseManifest(raw);
  if (!checked.ok) return checked;
  const signed = checkReleaseManifestSignature(base, checked.manifest, raw.signature, trustedKeys);
  return signed.ok ? checked : signed;
}

export function normalizeUpdateBaseUrl(base) {
  return String(base).trim().replace(/\/+$/u, "");
}

export function resolveUpdateBaseUrls(env = process.env) {
  const custom = env.MCODE_DIST_BASE_URL?.trim();
  return custom ? [normalizeUpdateBaseUrl(custom)] : [...DEFAULT_UPDATE_BASE_URLS];
}

/** 与 install.sh 一致的布局判定：扁平布局直接取 <base>/<tarball>。 */
export function isFlatReleaseBase(base) {
  const normalized = normalizeUpdateBaseUrl(base);
  return (
    normalized.includes("/releases/download/") ||
    normalized.endsWith("/releases/latest/download") ||
    normalized.endsWith("/download/latest")
  );
}

export function resolveArchiveUrl(base, manifest) {
  const normalized = normalizeUpdateBaseUrl(base);
  return isFlatReleaseBase(normalized)
    ? `${normalized}/${manifest.tarball}`
    : `${normalized}/releases/${manifest.version}/${manifest.tarball}`;
}

/** 目标目录必须是 releasesDir 的直接子目录，且名称就是校验过的版本号。 */
export function resolveReleaseTargetDir(releasesDir, version) {
  if (!isStrictSemver(version)) {
    throw new Error(`Refusing to install release with invalid version ${describeValue(version)}`);
  }
  const base = resolve(releasesDir);
  const target = resolve(base, version);
  if (dirname(target) !== base || basename(target) !== version) {
    throw new Error(`Refusing to install release outside ${base}`);
  }
  return target;
}

export async function fetchLatestReleaseManifest({
  bases = resolveUpdateBaseUrls(),
  fetchImpl = fetch,
  timeoutMs = UPDATE_MANIFEST_TIMEOUT_MS,
  trustedKeys,
} = {}) {
  const failures = [];
  for (const rawBase of bases) {
    const base = normalizeUpdateBaseUrl(rawBase);
    try {
      const res = await fetchImpl(`${base}/latest.json`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const checked = admitReleaseManifest(base, await res.json(), trustedKeys);
      if (!checked.ok) throw new Error(`rejected manifest: ${checked.reason}`);
      return { base, manifest: checked.manifest };
    } catch (error) {
      failures.push(`${base}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Failed to fetch latest Mcode release metadata: ${failures.join("; ")}`);
}

async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    offset += bytesWritten;
  }
}

/**
 * 流式下载到新建文件（权限 0600），边写边计算 SHA-256。
 * 不限制总时长；连续 idleTimeoutMs 未收到数据（含等待响应头）即失败，超过 maxBytes 也失败。
 */
export async function downloadArchiveWithSha256(
  url,
  destPath,
  {
    idleTimeoutMs = UPDATE_DOWNLOAD_IDLE_TIMEOUT_MS,
    maxBytes = UPDATE_DOWNLOAD_MAX_BYTES,
    onProgress,
    fetchImpl = fetch,
  } = {},
) {
  const controller = new AbortController();
  let idleTimer;
  let stalled = false;
  const armIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, idleTimeoutMs);
  };
  const hash = createHash("sha256");
  let handle;
  let transferredBytes = 0;
  let totalBytes = 0;
  try {
    armIdleTimer();
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
    }
    totalBytes = Number(res.headers.get("content-length")) || 0;
    if (totalBytes > maxBytes) {
      throw new Error(`Update archive is too large (${totalBytes} bytes > ${maxBytes})`);
    }
    handle = await open(destPath, "wx", 0o600);
    const reader = res.body.getReader();
    while (true) {
      armIdleTimer();
      const { done, value } = await reader.read();
      clearTimeout(idleTimer);
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      transferredBytes += value.byteLength;
      if (transferredBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Update archive is too large (> ${maxBytes} bytes)`);
      }
      hash.update(value);
      await writeAll(handle, value);
      onProgress?.({ transferredBytes, totalBytes: totalBytes || undefined });
    }
  } catch (error) {
    if (stalled) {
      throw new Error(
        `Download stalled: no data received for ${Math.round(idleTimeoutMs / 1000)}s (${url})`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(idleTimer);
    await handle?.close().catch(() => undefined);
  }
  return { sha256: hash.digest("hex"), transferredBytes, totalBytes };
}

async function canonicalPath(target) {
  return await realpath(target).catch(() => resolve(target));
}

/**
 * 删除 releasesDir 中名称为严格 SemVer、且不在 keepPaths 内的目录；其它条目（暂存目录、文件、符号链接）不动。
 */
export async function pruneOldReleases(releasesDir, keepPaths) {
  const keep = new Set();
  for (const keepPath of keepPaths) {
    if (typeof keepPath === "string" && keepPath.trim()) {
      keep.add(await canonicalPath(keepPath.trim()));
    }
  }
  let entries;
  try {
    entries = await readdir(releasesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isStrictSemver(entry.name)) continue;
    const fullPath = join(releasesDir, entry.name);
    if (keep.has(await canonicalPath(fullPath))) continue;
    await rm(fullPath, { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}

/**
 * 解压已校验的发行包到 releases/<version>，原子切换 current，然后清理旧版本。
 * keepPaths：正在运行的发行包根目录等必须保留的路径。
 */
export async function installReleaseArchive({
  installDir,
  manifest,
  archivePath,
  keepPaths = [],
  warn,
}) {
  const releasesDir = join(resolve(installDir), "releases");
  await mkdir(releasesDir, { recursive: true });
  const targetDir = resolveReleaseTargetDir(releasesDir, manifest.version);
  const currentLink = join(resolve(installDir), "current");
  const previousTarget = await readlink(currentLink)
    .then((target) => resolve(dirname(currentLink), target))
    .catch(() => null);
  // 暂存目录以 "." 开头、位于 releases/ 内：与目标同一文件系统，rename 原子，且不会被清理逻辑当成版本目录。
  const stageDir = await mkdtemp(join(releasesDir, `.stage-${manifest.version}-`));
  try {
    await execFileAsync("tar", ["-xzf", archivePath, "-C", stageDir]);
    const extracted = join(stageDir, "mcode");
    await access(join(extracted, "bin", "mcode.mjs"));
    const packageJson = JSON.parse(await readFile(join(extracted, "package.json"), "utf8"));
    if (packageJson?.version !== manifest.version) {
      throw new Error(
        `Archive version ${describeValue(packageJson?.version)} does not match manifest version ${manifest.version}`,
      );
    }
    // 允许覆盖 current 已指向的同版本目录（例如先用 `mcode update` 装好、Web 再点升级），
    // 但绝不替换正在运行的发行包目录。
    const targetCanonical = await canonicalPath(targetDir);
    for (const keepPath of keepPaths) {
      if (typeof keepPath === "string" && keepPath.trim()) {
        if ((await canonicalPath(keepPath.trim())) === targetCanonical) {
          throw new Error(`Refusing to replace the running release ${manifest.version}`);
        }
      }
    }
    await rm(targetDir, { recursive: true, force: true });
    await rename(extracted, targetDir);
    const tempLink = `${currentLink}.tmp-${process.pid}`;
    await rm(tempLink, { force: true });
    await symlink(targetDir, tempLink);
    await rename(tempLink, currentLink);
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
  }
  let pruned = [];
  try {
    pruned = await pruneOldReleases(releasesDir, [targetDir, previousTarget, ...keepPaths]);
  } catch (error) {
    warn?.(
      `Failed to prune old releases: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { targetDir, previousTarget, pruned };
}
