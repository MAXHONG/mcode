/**
 * Linux Web 发行版在线升级路由（/api/web-update/*）。
 *
 * 修复原因（2026-12-10）：
 * - 下载使用 180 秒总超时，90MB 包要求 ≥0.5MB/s，慢速网络必然失败 → 改为 60 秒空闲超时；
 * - 整个包缓冲在内存里再计算 SHA-256 → 流式写入私有临时文件并边写边算；
 * - 旧 releases 目录从不清理 → 切换成功后只保留新版本、上一个版本与正在运行的版本；
 * - apply 在后台失败后只写服务端日志，Web 界面无任何提示 → 失败信息通过 status 的 error 字段返回；
 * - 版本比较不支持预发布号、tarball 校验不完整 → 使用 releaseManifest.ts 中与 `mcode update` 一致的规则。
 */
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
  type FileHandle,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PostUpdateReleaseNotesPayload, UpdateStatePayload } from "@mcode/shared";
import type { Hono } from "hono";
import type { ReleaseManifest, WebSelfUpdateError, WebSelfUpdateRouteOptions } from "./contract.js";
import {
  admitReleaseManifest,
  isNewerVersion,
  isStrictSemver,
  normalizeUpdateBaseUrl,
  readReleaseNotes,
  resolveArchiveUrl,
} from "./releaseManifest.js";

const execFileAsync = promisify(execFile);

export const WEB_UPDATE_RESTART_EXIT_CODE = 75;
const WEB_UPDATE_MANIFEST_BASES = [
  "https://mcode.hjh.im/download/latest",
  "https://github.com/MAXHONG/mcode/releases/latest/download",
] as const;
const MANIFEST_TIMEOUT_MS = 8_000;
const MANIFEST_RECHECK_MS = 60_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;

interface PendingRelease extends ReleaseManifest {
  base: string;
  releaseNotes?: PostUpdateReleaseNotesPayload;
}

/** 各更新阶段都带上版本和要点：页面在任何阶段刷新，更新按钮都能显示这一版更新了什么。 */
function describeRelease({ version, releaseNotes }: PendingRelease) {
  return { version, ...(releaseNotes ? { releaseNotes } : {}) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function canonicalPath(target: string): Promise<string> {
  return await realpath(target).catch(() => resolve(target));
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    offset += bytesWritten;
  }
}

/**
 * 流式下载到新建文件（权限 0600），边写边计算 SHA-256；连续 60 秒未收到数据即失败，不限制总时长。
 */
async function downloadArchive(
  url: string,
  destPath: string,
  onProgress: (transferredBytes: number, totalBytes: number) => void,
): Promise<string> {
  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  const armIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, DOWNLOAD_IDLE_TIMEOUT_MS);
  };
  const hash = createHash("sha256");
  let handle: FileHandle | undefined;
  try {
    armIdleTimer();
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download update archive (HTTP ${res.status})`);
    }
    const totalBytes = Number(res.headers.get("content-length")) || 0;
    if (totalBytes > DOWNLOAD_MAX_BYTES) {
      throw new Error(`Update archive is too large (${totalBytes} bytes)`);
    }
    handle = await open(destPath, "wx", 0o600);
    const reader = res.body.getReader();
    let transferredBytes = 0;
    while (true) {
      armIdleTimer();
      const { done, value } = await reader.read();
      clearTimeout(idleTimer);
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      transferredBytes += value.byteLength;
      if (transferredBytes > DOWNLOAD_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("Update archive is too large");
      }
      hash.update(value);
      await writeAll(handle, value);
      onProgress(transferredBytes, totalBytes);
    }
  } catch (error) {
    if (stalled) {
      throw new Error(
        `Download stalled: no data received for ${DOWNLOAD_IDLE_TIMEOUT_MS / 1000}s`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(idleTimer);
    await handle?.close().catch(() => undefined);
  }
  return hash.digest("hex");
}

/** 删除 releasesDir 中名称为严格 SemVer 且不在 keepPaths 内的目录；其它条目不动。 */
async function pruneOldReleases(
  releasesDir: string,
  keepPaths: ReadonlyArray<string | null | undefined>,
): Promise<string[]> {
  const keep = new Set<string>();
  for (const keepPath of keepPaths) {
    if (keepPath?.trim()) keep.add(await canonicalPath(keepPath.trim()));
  }
  const entries = await readdir(releasesDir, { withFileTypes: true }).catch(() => []);
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isStrictSemver(entry.name)) continue;
    const fullPath = join(releasesDir, entry.name);
    if (keep.has(await canonicalPath(fullPath))) continue;
    await rm(fullPath, { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}

function resolveReleaseTargetDir(releasesDir: string, version: string): string {
  const base = resolve(releasesDir);
  const target = resolve(base, version);
  if (!isStrictSemver(version) || dirname(target) !== base || basename(target) !== version) {
    throw new Error(`Refusing to install release outside ${base}`);
  }
  return target;
}

export function registerWebSelfUpdateRoutes(app: Hono, options: WebSelfUpdateRouteOptions): void {
  const { currentVersion, log } = options;
  const enabled = process.env.MCODE_WEB_UPGRADE_ENABLED === "1";
  const installDir = resolve(
    process.env.MCODE_DIST_HOME?.trim() ||
      join(process.env.HOME?.trim() || homedir(), ".mcode", "runtime"),
  );
  // 必须保留的运行中版本：本 server 所在发行包与 Web 监管启动器所在发行包。
  const runtimeKeepPaths = [
    process.env.MCODE_DIST_RUNTIME_ROOT?.trim(),
    process.env.MCODE_WEB_SUPERVISOR_ROOT?.trim(),
  ];
  let state: UpdateStatePayload = { kind: "idle", enabled };
  let lastCheckedAt = 0;
  let pendingRelease: PendingRelease | null = null;
  let lastError: WebSelfUpdateError | null = null;
  let applyInFlight: Promise<void> | null = null;

  const refreshManifest = async (force: boolean): Promise<void> => {
    if (!enabled) return;
    if (state.kind === "download-progress" || state.kind === "update-downloaded") return;
    if (!force && Date.now() - lastCheckedAt < MANIFEST_RECHECK_MS) return;
    lastCheckedAt = Date.now();
    const customBase = process.env.MCODE_DIST_BASE_URL?.trim();
    const bases = customBase
      ? [normalizeUpdateBaseUrl(customBase)]
      : [...WEB_UPDATE_MANIFEST_BASES];
    for (const base of bases) {
      try {
        const res = await fetch(`${base}/latest.json`, {
          signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
        });
        if (!res.ok) continue;
        const raw: unknown = await res.json();
        const checked = admitReleaseManifest(base, raw);
        if (!checked.ok) {
          log("web self-update: rejected release manifest", base, checked.reason);
          continue;
        }
        const { version } = checked.manifest;
        if (isNewerVersion(version, currentVersion)) {
          const markdown = readReleaseNotes(base, raw, version);
          pendingRelease = {
            base,
            ...checked.manifest,
            ...(markdown
              ? { releaseNotes: { version, title: `Mcode v${version}`, markdown } }
              : {}),
          };
          state = { kind: "update-available", enabled: true, ...describeRelease(pendingRelease) };
        } else {
          pendingRelease = null;
          state = { kind: "idle", enabled: true };
        }
        return;
      } catch {
        // 尝试下一个镜像源
      }
    }
  };

  const applyPendingUpdate = async (): Promise<void> => {
    if (!pendingRelease) await refreshManifest(true);
    const target = pendingRelease;
    if (!target) {
      state = { kind: "idle", enabled: true };
      return;
    }
    const archiveUrl = resolveArchiveUrl(target.base, target);
    state = {
      kind: "download-progress",
      enabled: true,
      ...describeRelease(target),
      progress: "0",
    };
    const tempDir = await mkdtemp(join(tmpdir(), "mcode-web-update-"));
    const archivePath = join(tempDir, target.tarball);
    const releasesDir = join(installDir, "releases");
    let stageDir: string | null = null;
    try {
      const actualSha = await downloadArchive(
        archiveUrl,
        archivePath,
        (transferredBytes, totalBytes) => {
          const pct =
            totalBytes > 0 ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100)) : 50;
          state = {
            kind: "download-progress",
            enabled: true,
            ...describeRelease(target),
            progress: String(pct),
            transferredBytes,
            ...(totalBytes > 0 ? { totalBytes } : {}),
          };
        },
      );
      if (actualSha !== target.sha256) {
        throw new Error(`SHA-256 mismatch for ${target.tarball}`);
      }

      await mkdir(releasesDir, { recursive: true });
      const targetDir = resolveReleaseTargetDir(releasesDir, target.version);
      const currentLink = join(installDir, "current");
      const previousTarget = await readlink(currentLink)
        .then((link) => resolve(dirname(currentLink), link))
        .catch(() => null);
      const targetCanonical = await canonicalPath(targetDir);
      for (const keepPath of runtimeKeepPaths) {
        if (keepPath && (await canonicalPath(keepPath)) === targetCanonical) {
          throw new Error(`Refusing to replace the running release ${target.version}`);
        }
      }
      // 暂存目录位于 releases/ 内且以 "." 开头：rename 原子，且不会被清理逻辑当成版本目录。
      stageDir = await mkdtemp(join(releasesDir, `.stage-${target.version}-`));
      await execFileAsync("tar", ["-xzf", archivePath, "-C", stageDir]);
      const extracted = join(stageDir, "mcode");
      await access(join(extracted, "bin", "mcode.mjs"));
      const packageJson = JSON.parse(await readFile(join(extracted, "package.json"), "utf8")) as {
        version?: unknown;
      };
      if (packageJson.version !== target.version) {
        throw new Error(`Archive version does not match manifest version ${target.version}`);
      }
      await rm(targetDir, { recursive: true, force: true });
      await rename(extracted, targetDir);
      const tempLink = `${currentLink}.tmp-${process.pid}`;
      await rm(tempLink, { force: true });
      await symlink(targetDir, tempLink);
      await rename(tempLink, currentLink);
      try {
        const pruned = await pruneOldReleases(releasesDir, [
          targetDir,
          previousTarget,
          ...runtimeKeepPaths,
        ]);
        if (pruned.length > 0) log("web self-update: removed old releases", pruned.join(", "));
      } catch (error) {
        log("web self-update: failed to prune old releases", errorMessage(error));
      }
      lastError = null;
      state = { kind: "update-downloaded", enabled: true, ...describeRelease(target) };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      if (stageDir) await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  app.get("/api/web-update/status", async (c) => {
    const force = c.req.query("check") === "1";
    await refreshManifest(force);
    return c.json({ currentVersion, state, ...(lastError ? { error: lastError } : {}) });
  });

  app.post("/api/web-update/apply", async (c) => {
    if (!enabled) {
      return c.json(
        { error: "Web self-update is only available in the Mcode CLI/Web distribution." },
        400,
      );
    }
    if (!applyInFlight && state.kind !== "update-downloaded") {
      lastError = null;
      applyInFlight = applyPendingUpdate()
        .catch((err: unknown) => {
          const message = errorMessage(err);
          log("web self-update failed", message);
          lastError = {
            message,
            ...(pendingRelease ? { version: pendingRelease.version } : {}),
            at: Date.now(),
          };
          state = pendingRelease
            ? { kind: "update-available", enabled: true, ...describeRelease(pendingRelease) }
            : { kind: "idle", enabled: true };
        })
        .finally(() => {
          applyInFlight = null;
        });
    }
    return c.json({ ok: true, state });
  });

  app.post("/api/web-update/restart", (c) => {
    if (!enabled || state.kind !== "update-downloaded") {
      return c.json({ error: "No downloaded update is ready to apply." }, 400);
    }
    // 以 75 退出交给发行包启动器（唯一监管者）替换进程，见 specs/mcode-unified-distribution.md。
    // 直接退出会让连接器的租约和整理中的文档等到超时，新进程才能接手，因此先收尾；收尾失败也要重启。
    setTimeout(() => {
      void Promise.resolve(options.beforeRestart?.())
        .catch((error: unknown) => log("web self-update: cleanup failed", errorMessage(error)))
        .finally(() => process.exit(WEB_UPDATE_RESTART_EXIT_CODE));
    }, 300).unref();
    return c.json({ ok: true, restarting: true, version: state.version });
  });
}
