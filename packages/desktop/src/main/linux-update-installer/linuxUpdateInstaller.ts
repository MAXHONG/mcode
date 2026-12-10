import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, chmod, copyFile, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { LinuxUpdateInstallFailureReason } from "@mcode/shared";
import type {
  LinuxCommandResult,
  LinuxUpdateInstallResult,
  LinuxUpdateInstallTarget,
  LinuxUpdateInstallerDeps,
  LinuxUpdatePackageKind,
} from "./contract.js";

/** 包管理器安装（含用户在授权窗口输入密码）的最长等待；超过视为失败但不退出应用。 */
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const QUERY_TIMEOUT_MS = 20_000;
const DETAIL_MAX_CHARS = 2_000;
const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const STANDARD_BIN_DIRS = [
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
];

/**
 * 以 root 执行的安装脚本，安装包路径以位置参数 "$1" 传入，不拼进脚本文本，避免 shell 注入。
 *
 * 修复原因（2026-12-10 Docker 实测）：electron-updater DebUpdater 在 `dpkg -i` 失败后执行
 * `apt-get install -f -y`，后者成功即判定安装成功并重启，实际版本未变。这里：
 * - deb 优先 `apt-get install <绝对路径>`：先解析依赖再解包，不会留下解包一半的包；
 *   `DPkg::Lock::Timeout` 等待 unattended-upgrades 释放锁（旧 apt 会忽略该选项）；
 *   apt 因系统里其他无关的损坏包拒绝执行时，再用 `dpkg -i` 直接安装一次；
 * - 不做 `apt-get -f` 兜底，成功与否最终只由已安装版本查询裁决。
 */
const INSTALL_SCRIPTS: Record<Exclude<LinuxUpdatePackageKind, "appimage">, string> = {
  deb: [
    `export PATH=${SYSTEM_PATH}`,
    "export DEBIAN_FRONTEND=noninteractive",
    "if command -v apt-get >/dev/null 2>&1; then",
    '  apt-get install -y --allow-downgrades -o DPkg::Lock::Timeout=120 "$1" && exit 0',
    "fi",
    'exec dpkg -i "$1"',
  ].join("\n"),
  rpm: [
    `export PATH=${SYSTEM_PATH}`,
    "if command -v zypper >/dev/null 2>&1; then",
    '  exec zypper --non-interactive --no-refresh install --allow-unsigned-rpm -f "$1"',
    "elif command -v dnf >/dev/null 2>&1; then",
    '  exec dnf install --nogpgcheck -y "$1"',
    "elif command -v yum >/dev/null 2>&1; then",
    '  exec yum install --nogpgcheck -y "$1"',
    "fi",
    'exec rpm -Uvh --replacepkgs "$1"',
  ].join("\n"),
  pacman: [`export PATH=${SYSTEM_PATH}`, 'exec pacman -U --noconfirm "$1"'].join("\n"),
};

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildLinuxManualInstallCommand(
  kind: LinuxUpdatePackageKind,
  installerPath: string,
  destination?: string,
): string {
  const file = shellQuote(installerPath);
  switch (kind) {
    case "deb":
      return `sudo apt install ${file}`;
    case "rpm":
      return `sudo dnf install ${file}`;
    case "pacman":
      return `sudo pacman -U ${file}`;
    case "appimage":
      return destination
        ? `cp ${file} ${shellQuote(destination)} && chmod +x ${shellQuote(destination)}`
        : `chmod +x ${file} && ${file}`;
  }
}

function truncateDetail(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > DETAIL_MAX_CHARS ? `…${trimmed.slice(-DETAIL_MAX_CHARS)}` : trimmed;
}

function describeCommandResult(result: LinuxCommandResult): string {
  return truncateDetail(
    [
      `code=${result.code ?? "null"}`,
      result.signal ? `signal=${result.signal}` : "",
      result.errorCode ? `error=${result.errorCode}` : "",
      result.stderr,
      result.stdout,
    ]
      .filter(Boolean)
      .join(" | "),
  );
}

/**
 * pkexec 退出码：126 = 用户关闭授权窗口；127 = 未授权 / 无授权程序 / 自身无法提权。
 * 安装脚本自身的失败退出码（apt 100、dpkg 1/2 等）原样透传。
 */
export function classifyPrivilegedInstallFailure(
  result: LinuxCommandResult,
): LinuxUpdateInstallFailureReason {
  const output = `${result.stderr}\n${result.stdout}`;
  if (result.errorCode === "ENOENT") return "no-agent";
  if (/must be setuid root|no new privileges|NoNewPrivs/i.test(output)) return "restart-required";
  if (/no authentication agent|polkit agent|authentication agent found/i.test(output)) {
    return "no-agent";
  }
  if (result.code === 126) return "cancelled";
  if (/not authorized|authorization failed|authentication failure/i.test(output)) {
    return "not-authorized";
  }
  if (result.code === 127) return "not-authorized";
  if (result.code === null) return "unknown";
  return "package-manager";
}

export function hasNoNewPrivs(processStatus: string | null): boolean {
  return Boolean(processStatus && /^NoNewPrivs:\s*1\s*$/m.test(processStatus));
}

/** 去掉 epoch（`1:`）与发行号（`-1`），用于无法读取包元数据时的版本兜底比较。 */
export function normalizeLinuxPackageVersion(version: string): string {
  return version
    .trim()
    .replace(/^\d+:/, "")
    .replace(/-\d+(\.[\w.]+)?$/, "");
}

const defaultDeps: LinuxUpdateInstallerDeps = {
  runCommand(file, args, options) {
    return new Promise((resolve) => {
      execFile(
        file,
        [...args],
        {
          encoding: "utf8",
          timeout: options.timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, LC_ALL: "C", LANG: "C" },
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ code: 0, stdout, stderr });
            return;
          }
          const err = error as NodeJS.ErrnoException & {
            code?: number | string;
            signal?: string | null;
          };
          resolve({
            code: typeof err.code === "number" ? err.code : null,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            ...(typeof err.code === "string" ? { errorCode: err.code } : {}),
            signal: err.signal ?? null,
          });
        },
      );
    });
  },
  async readProcessStatus() {
    try {
      return await readFile("/proc/self/status", "utf8");
    } catch {
      return null;
    }
  },
  async findExecutable(name) {
    // 只信任 PATH 中的绝对路径与标准系统目录，防止相对路径或工作区目录劫持 pkexec / dpkg。
    const pathDirs = (process.env.PATH ?? "").split(":").filter((dir) => dir && isAbsolute(dir));
    for (const dir of [...STANDARD_BIN_DIRS, ...pathDirs]) {
      const candidate = join(dir, name);
      try {
        await access(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        // 继续查找下一个目录。
      }
    }
    return null;
  },
};

function resolveDeps(overrides?: Partial<LinuxUpdateInstallerDeps>): LinuxUpdateInstallerDeps {
  return { ...defaultDeps, ...overrides };
}

function extensionMatches(kind: LinuxUpdatePackageKind, installerPath: string): boolean {
  const lower = installerPath.toLowerCase();
  switch (kind) {
    case "deb":
      return lower.endsWith(".deb");
    case "rpm":
      return lower.endsWith(".rpm");
    case "pacman":
      return lower.endsWith(".pkg.tar.zst") || lower.endsWith(".pacman");
    case "appimage":
      return lower.endsWith(".appimage");
  }
}

export async function detectLinuxUpdatePackageKind(input: {
  resourcesPath: string;
  installerPath: string;
  appImagePath?: string;
}): Promise<LinuxUpdatePackageKind | null> {
  let packageType: string | null = null;
  try {
    packageType = (await readFile(join(input.resourcesPath, "package-type"), "utf8")).trim();
  } catch {
    packageType = null;
  }
  // 与 electron-updater 选择更新器的依据一致：resources/package-type 决定系统包类型，
  // 没有该文件且运行在 AppImage 中才是 AppImage。下载文件扩展名必须一致，禁止跨格式安装。
  const kind: LinuxUpdatePackageKind | null =
    packageType === "deb" || packageType === "rpm" || packageType === "pacman"
      ? packageType
      : input.appImagePath?.trim()
        ? "appimage"
        : null;
  if (!kind || !extensionMatches(kind, input.installerPath)) return null;
  return kind;
}

interface PackageIdentity {
  name: string;
  version: string;
}

async function readPackageIdentity(
  kind: Exclude<LinuxUpdatePackageKind, "appimage">,
  installerPath: string,
  deps: LinuxUpdateInstallerDeps,
): Promise<PackageIdentity | null> {
  if (kind === "deb") {
    const tool = await deps.findExecutable("dpkg-deb");
    if (!tool) return null;
    const result = await deps.runCommand(tool, ["-f", installerPath, "Package", "Version"], {
      timeoutMs: QUERY_TIMEOUT_MS,
    });
    if (result.code !== 0) return null;
    const name = /^Package:\s*(\S+)/m.exec(result.stdout)?.[1];
    const version = /^Version:\s*(\S+)/m.exec(result.stdout)?.[1];
    return name && version ? { name, version } : null;
  }
  if (kind === "rpm") {
    const tool = await deps.findExecutable("rpm");
    if (!tool) return null;
    const result = await deps.runCommand(
      tool,
      ["-qp", "--qf", "%{NAME}\\n%{VERSION}-%{RELEASE}\\n", installerPath],
      { timeoutMs: QUERY_TIMEOUT_MS },
    );
    if (result.code !== 0) return null;
    const [name, version] = result.stdout.trim().split("\n");
    return name && version ? { name: name.trim(), version: version.trim() } : null;
  }
  const tool = await deps.findExecutable("pacman");
  if (!tool) return null;
  const result = await deps.runCommand(tool, ["-Qp", installerPath], {
    timeoutMs: QUERY_TIMEOUT_MS,
  });
  if (result.code !== 0) return null;
  const [name, version] = result.stdout.trim().split(/\s+/);
  return name && version ? { name, version } : null;
}

async function queryInstalledVersions(
  kind: Exclude<LinuxUpdatePackageKind, "appimage">,
  packageName: string,
  deps: LinuxUpdateInstallerDeps,
): Promise<string[]> {
  if (kind === "deb") {
    const tool = await deps.findExecutable("dpkg-query");
    if (!tool) return [];
    const result = await deps.runCommand(
      tool,
      ["-W", "-f=${Status}\\t${Version}\\n", packageName],
      { timeoutMs: QUERY_TIMEOUT_MS },
    );
    if (result.code !== 0) return [];
    // 只承认完整安装（install ok installed），解包一半（half-configured / unpacked）不算成功。
    return result.stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([status, version]) => status?.trim() === "install ok installed" && version)
      .map(([, version]) => version!.trim());
  }
  if (kind === "rpm") {
    const tool = await deps.findExecutable("rpm");
    if (!tool) return [];
    const result = await deps.runCommand(
      tool,
      ["-q", "--qf", "%{VERSION}-%{RELEASE}\\n", packageName],
      { timeoutMs: QUERY_TIMEOUT_MS },
    );
    if (result.code !== 0) return [];
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  const tool = await deps.findExecutable("pacman");
  if (!tool) return [];
  const result = await deps.runCommand(tool, ["-Q", packageName], { timeoutMs: QUERY_TIMEOUT_MS });
  if (result.code !== 0) return [];
  const version = result.stdout.trim().split(/\s+/)[1];
  return version ? [version] : [];
}

function isTargetInstalled(
  installedVersions: readonly string[],
  identity: PackageIdentity | null,
  targetVersion: string,
): boolean {
  if (identity) return installedVersions.includes(identity.version);
  const target = targetVersion.trim();
  return installedVersions.some((version) => {
    const normalized = normalizeLinuxPackageVersion(version);
    return normalized === target || normalized.replace(/[~_]/g, "-") === target;
  });
}

function failure(
  reason: LinuxUpdateInstallFailureReason,
  detail: string,
  manualCommand?: string,
): LinuxUpdateInstallResult {
  return {
    ok: false,
    reason,
    detail: truncateDetail(detail),
    ...(manualCommand ? { manualCommand } : {}),
  };
}

async function installSystemPackage(
  target: LinuxUpdateInstallTarget & { kind: Exclude<LinuxUpdatePackageKind, "appimage"> },
  deps: LinuxUpdateInstallerDeps,
): Promise<LinuxUpdateInstallResult> {
  const manualCommand = buildLinuxManualInstallCommand(target.kind, target.installerPath);
  const identity = await readPackageIdentity(target.kind, target.installerPath, deps);
  // 包元数据读不到时，用当前可执行文件名兜底（Mcode 的 Linux 可执行名与包名一致：mcode / mcode-preview）。
  const packageName = identity?.name ?? basename(target.executablePath);

  // 上一次已安装成功但重启被推迟（数据迁移 / 退出确认）时不重复执行包管理器，直接进入重启。
  const before = await queryInstalledVersions(target.kind, packageName, deps);
  if (isTargetInstalled(before, identity, target.version)) {
    deps.logger?.info("[linux-update] target version already installed, skip package manager");
    return { ok: true, relaunchPath: target.executablePath, installedVersion: identity?.version };
  }

  if (hasNoNewPrivs(await deps.readProcessStatus())) {
    // 当前进程由旧版 app.relaunch() 拉起，内核禁止 setuid 提权；尝试 pkexec 只会得到 "must be setuid root"。
    return failure("restart-required", "NoNewPrivs=1 in /proc/self/status", manualCommand);
  }

  const script = INSTALL_SCRIPTS[target.kind];
  const isRoot = process.getuid?.() === 0;
  let result: LinuxCommandResult;
  if (isRoot) {
    result = await deps.runCommand(
      "/bin/sh",
      ["-c", script, "mcode-update", target.installerPath],
      {
        timeoutMs: INSTALL_TIMEOUT_MS,
      },
    );
  } else {
    const pkexec = await deps.findExecutable("pkexec");
    if (!pkexec) return failure("no-agent", "pkexec not found", manualCommand);
    deps.logger?.info("[linux-update] requesting system authorization via pkexec", {
      kind: target.kind,
    });
    // --disable-internal-agent：没有图形授权程序时立即失败，而不是在启动 Mcode 的终端里无限等待输入。
    result = await deps.runCommand(
      pkexec,
      ["--disable-internal-agent", "/bin/sh", "-c", script, "mcode-update", target.installerPath],
      { timeoutMs: INSTALL_TIMEOUT_MS },
    );
  }

  if (result.code !== 0) {
    const reason = isRoot ? "package-manager" : classifyPrivilegedInstallFailure(result);
    return failure(reason, describeCommandResult(result), manualCommand);
  }

  const after = await queryInstalledVersions(target.kind, packageName, deps);
  if (!isTargetInstalled(after, identity, target.version)) {
    return failure(
      "verification",
      `installed=${after.join(",") || "none"} expected=${identity?.version ?? target.version} | ${describeCommandResult(result)}`,
      manualCommand,
    );
  }
  return { ok: true, relaunchPath: target.executablePath, installedVersion: identity?.version };
}

export function resolveAppImageDestination(appImagePath: string, installerPath: string): string {
  const existingName = basename(appImagePath);
  // 与 electron-updater 一致：文件名不含版本号说明用户自定义了固定名称，原地覆盖；
  // 含版本号时新文件使用新版本文件名，旧文件随后删除。
  if (basename(installerPath) === existingName || !/\d+\.\d+\.\d+/.test(existingName)) {
    return appImagePath;
  }
  return join(dirname(appImagePath), basename(installerPath));
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM" || code === "EROFS";
}

async function installAppImage(
  target: LinuxUpdateInstallTarget,
  deps: LinuxUpdateInstallerDeps,
): Promise<LinuxUpdateInstallResult> {
  const appImagePath = target.appImagePath?.trim();
  if (!appImagePath || !isAbsolute(appImagePath) || appImagePath.includes("\0")) {
    return failure("unknown", `invalid APPIMAGE path: ${appImagePath ?? "(unset)"}`);
  }
  const destination = resolveAppImageDestination(appImagePath, target.installerPath);
  const manualCommand = buildLinuxManualInstallCommand(
    "appimage",
    target.installerPath,
    destination,
  );
  const tempPath = join(
    dirname(destination),
    `.${basename(destination)}.mcode-update-${process.pid}-${Date.now()}`,
  );
  try {
    // 先完整写入同目录临时文件并赋可执行权限，再 rename 原子替换；任何一步失败旧文件都保持可用。
    await copyFile(target.installerPath, tempPath);
    await chmod(tempPath, 0o755);
    await rename(tempPath, destination);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    const message = error instanceof Error ? error.message : String(error);
    return failure(
      isPermissionError(error) ? "appimage-not-writable" : "unknown",
      `replace AppImage failed: ${message}`,
      manualCommand,
    );
  }
  if (destination !== appImagePath) {
    // 正在运行的 AppImage 已挂载，删除文件不影响当前进程；删除失败只留下旧文件，不影响新版本启动。
    await unlink(appImagePath).catch((error: unknown) => {
      deps.logger?.warn("[linux-update] remove previous AppImage failed", {
        appImagePath,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return { ok: true, relaunchPath: destination };
}

export async function installLinuxUpdate(
  target: LinuxUpdateInstallTarget,
  overrides?: Partial<LinuxUpdateInstallerDeps>,
): Promise<LinuxUpdateInstallResult> {
  const deps = resolveDeps(overrides);
  if (!isAbsolute(target.installerPath) || /[\0\n\r]/.test(target.installerPath)) {
    return failure("unknown", `invalid installer path: ${target.installerPath}`);
  }
  try {
    await access(target.installerPath, fsConstants.R_OK);
  } catch {
    return failure("unknown", `installer missing: ${target.installerPath}`);
  }
  if (target.kind === "appimage") return installAppImage(target, deps);
  return installSystemPackage({ ...target, kind: target.kind }, deps);
}
