import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { LinuxRelaunchCommand } from "./contract.js";

/**
 * 修复原因（2026-12-10 Docker 实测）：Electron 的 app.relaunch() 通过 relauncher 辅助进程拉起新实例，
 * 该辅助进程以 PR_SET_NO_NEW_PRIVS 启动，新实例继承 NoNewPrivs=1；此后 pkexec 报
 * "must be setuid root"、sudo 报 "no new privileges"，deb/rpm/pacman 自动更新必然失败，
 * 用户看到「点更新 → 重启 → 仍是旧版」的循环。这里改由主进程直接 spawn 一个等待旧进程退出后
 * exec 新版本的 /bin/sh，Node 的 spawn 不设置 no_new_privs，新实例保持可提权。
 */
const WAIT_THEN_EXEC_SCRIPT = [
  'pid="$1"',
  "shift",
  "i=0",
  // 单实例锁要求旧进程完全退出后再启动；最多等待约 60 秒，避免旧进程卡死时永远不重启。
  'while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 300 ]; do',
  "  sleep 0.2 2>/dev/null || sleep 1",
  "  i=$((i + 1))",
  "done",
  'exec "$@"',
].join("\n");

/** 只保留影响 Electron/Chromium 启动成败的开关，不复制 deep link、文件路径或调试端口。 */
const RELAUNCH_ARG_NAMES = new Set([
  "--no-sandbox",
  "--disable-gpu",
  "--disable-software-rasterizer",
  "--enable-wayland-ime",
]);
const RELAUNCH_ARG_PREFIXES = [
  "--use-gl=",
  "--use-angle=",
  "--disable-features=",
  "--enable-features=",
  "--ozone-platform=",
  "--ozone-platform-hint=",
  "--gtk-version=",
];

/** AppImage runtime 为子进程设置的变量；新 AppImage 会重新设置，旧值指向即将卸载的挂载点。 */
const APPIMAGE_RUNTIME_ENV_KEYS = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] as const;
const PATH_LIKE_ENV_KEYS = [
  "PATH",
  "LD_LIBRARY_PATH",
  "XDG_DATA_DIRS",
  "GSETTINGS_SCHEMA_DIR",
  "QT_PLUGIN_PATH",
] as const;
/** systemd 用户管理器拉起的进程不继承调用方环境，图形会话与语言相关变量需显式传入。 */
const SYSTEMD_RUN_ENV_KEYS = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_TYPE",
  "XDG_SESSION_DESKTOP",
  "DESKTOP_SESSION",
  "GDK_BACKEND",
  "ELECTRON_OZONE_PLATFORM_HINT",
  "APPIMAGE_EXTRACT_AND_RUN",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
] as const;
const STANDARD_BIN_DIRS = ["/usr/local/bin", "/usr/bin", "/bin"];
const SYSTEMD_RUN_TIMEOUT_MS = 5_000;

export function filterLinuxRelaunchArgs(argv: readonly string[]): string[] {
  const seen = new Set<string>();
  const args: string[] = [];
  for (const arg of argv) {
    const allowed =
      RELAUNCH_ARG_NAMES.has(arg) || RELAUNCH_ARG_PREFIXES.some((prefix) => arg.startsWith(prefix));
    if (!allowed || seen.has(arg)) continue;
    seen.add(arg);
    args.push(arg);
  }
  return args;
}

export function sanitizeLinuxRelaunchEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  const appDir = env.APPDIR?.trim();
  for (const key of APPIMAGE_RUNTIME_ENV_KEYS) delete env[key];
  if (appDir) {
    for (const key of PATH_LIKE_ENV_KEYS) {
      const value = env[key];
      if (value === undefined) continue;
      const kept = value
        .split(":")
        .filter((entry) => entry && !entry.startsWith(appDir))
        .join(":");
      if (kept) env[key] = kept;
      else delete env[key];
    }
  }
  // Electron 在部分桌面环境改写 XDG_CURRENT_DESKTOP 并保存原值；新实例应看到用户会话的原始值。
  if (env.ORIGINAL_XDG_CURRENT_DESKTOP) {
    env.XDG_CURRENT_DESKTOP = env.ORIGINAL_XDG_CURRENT_DESKTOP;
    delete env.ORIGINAL_XDG_CURRENT_DESKTOP;
  }
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function buildLinuxRelaunchCommand(input: {
  pid: number;
  executablePath: string;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
}): LinuxRelaunchCommand {
  return {
    file: "/bin/sh",
    args: [
      "-c",
      WAIT_THEN_EXEC_SCRIPT,
      "mcode-relaunch",
      String(input.pid),
      input.executablePath,
      ...filterLinuxRelaunchArgs(input.argv),
    ],
    env: sanitizeLinuxRelaunchEnv(input.env),
  };
}

/**
 * NoNewPrivs 不可撤销，当前进程的任何后代都会继承；只有不属于本进程树的 systemd 用户管理器
 * 拉起的进程才能恢复为 NoNewPrivs=0。把 /bin/sh 等待命令包进 `systemd-run --user`。
 */
// systemd-run --setenv 以换行分隔参数且 C 字符串遇 NUL 截断；含这些字符的值直接丢弃，不做转义。
function isSafeSystemdEnvValue(value: string): boolean {
  return !value.includes("\n") && !value.includes("\r") && !value.includes("\0");
}

export function wrapLinuxRelaunchWithSystemdRun(
  command: LinuxRelaunchCommand,
  systemdRunPath: string,
): LinuxRelaunchCommand {
  const envArgs: string[] = [];
  for (const key of SYSTEMD_RUN_ENV_KEYS) {
    const value = command.env[key];
    if (value !== undefined && value !== "" && isSafeSystemdEnvValue(value)) {
      envArgs.push(`--setenv=${key}=${value}`);
    }
  }
  for (const [key, value] of Object.entries(command.env)) {
    if (key.startsWith("MCODE_") && value !== undefined && isSafeSystemdEnvValue(value)) {
      envArgs.push(`--setenv=${key}=${value}`);
    }
  }
  return {
    file: systemdRunPath,
    args: [
      "--user",
      "--collect",
      "--quiet",
      `--unit=mcode-relaunch-${Date.now()}`,
      ...envArgs,
      "--",
      command.file,
      ...command.args,
    ],
    env: command.env,
  };
}

type SpawnLike = (
  file: string,
  args: readonly string[],
  options: { detached: boolean; stdio: "ignore"; env: NodeJS.ProcessEnv },
) => { unref(): void; on?(event: "error", listener: (error: Error) => void): unknown };

export function spawnLinuxRelaunch(
  command: LinuxRelaunchCommand,
  spawnImpl: SpawnLike = spawn as unknown as SpawnLike,
): void {
  const child = spawnImpl(command.file, command.args, {
    detached: true,
    stdio: "ignore",
    env: command.env,
  });
  // 旧进程随后立即退出，异步 error 已无人处理；吞掉以免进程退出前抛出未捕获异常。
  child.on?.("error", () => {});
  child.unref();
}

function readNoNewPrivsSync(): boolean {
  try {
    return /^NoNewPrivs:\s*1\s*$/m.test(readFileSync("/proc/self/status", "utf8"));
  } catch {
    return false;
  }
}

function findExecutableSync(name: string): string | null {
  const pathDirs = (process.env.PATH ?? "").split(":").filter((dir) => dir && isAbsolute(dir));
  for (const dir of [...STANDARD_BIN_DIRS, ...pathDirs]) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // 继续查找。
    }
  }
  return null;
}

interface RelaunchableApp {
  isPackaged: boolean;
  relaunch(options?: { args?: string[]; execPath?: string }): void;
}

/**
 * 跨平台安排应用重启（调用方随后自行 app.exit / app.quit）。
 * Linux 打包态：不用 app.relaunch()（会让新实例继承 NoNewPrivs，见文件头注释），改用 relaunchLinuxApp；
 * AppImage 默认重启 $APPIMAGE 而不是即将卸载的挂载点内的 process.execPath。
 * 其他平台或 Linux 方案同步失败时回退 Electron 原生 app.relaunch()。
 */
export function relaunchAppPreservingPrivileges(
  appLike: RelaunchableApp,
  options: {
    executablePath?: string;
    logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  } = {},
): void {
  const appImagePath = process.env.APPIMAGE?.trim();
  const executablePath = options.executablePath ?? (appImagePath || process.execPath);
  const argv = process.argv.slice(1);
  if (process.platform === "linux" && appLike.isPackaged) {
    try {
      relaunchLinuxApp({
        pid: process.pid,
        executablePath,
        argv,
        env: process.env,
        logger: options.logger,
      });
      return;
    } catch (error) {
      options.logger?.warn(
        "[linux-relaunch] detached relaunch failed, fallback to app.relaunch:",
        error,
      );
    }
  }
  if (process.platform === "linux" && executablePath !== process.execPath) {
    appLike.relaunch({ execPath: executablePath, args: argv });
    return;
  }
  appLike.relaunch();
}

export interface RelaunchLinuxAppOptions {
  executablePath: string;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  pid: number;
  logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}

/**
 * 安排「旧进程退出后启动新版本」。调用方随后必须立即 app.exit(0)。
 * 当前进程已带 NoNewPrivs 时优先经 systemd 用户管理器拉起（同步等待 systemd-run 确认单元已启动，
 * 失败再退回 detached spawn）；否则直接 detached spawn。spawn 同步失败时抛出，由调用方回退 app.relaunch()。
 */
export function relaunchLinuxApp(options: RelaunchLinuxAppOptions): "systemd-run" | "spawn" {
  const command = buildLinuxRelaunchCommand(options);
  if (readNoNewPrivsSync()) {
    const systemdRun = findExecutableSync("systemd-run");
    if (systemdRun) {
      const wrapped = wrapLinuxRelaunchWithSystemdRun(command, systemdRun);
      const result = spawnSync(wrapped.file, wrapped.args, {
        env: wrapped.env,
        stdio: "ignore",
        timeout: SYSTEMD_RUN_TIMEOUT_MS,
      });
      if (result.status === 0) {
        options.logger?.info("[linux-relaunch] scheduled via systemd-run to clear NoNewPrivs");
        return "systemd-run";
      }
      options.logger?.warn("[linux-relaunch] systemd-run failed, fallback to detached spawn", {
        status: result.status,
        error: result.error?.message,
      });
    }
  }
  spawnLinuxRelaunch(command);
  return "spawn";
}
