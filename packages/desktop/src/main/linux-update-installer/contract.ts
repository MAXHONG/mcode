/**
 * desktop-linux-update-installer 对外契约：Linux 桌面更新「先安装、校验，再退出重启」。
 * spec：docs/desktop/linux-update-install-first.md
 */
import type { LinuxUpdateInstallFailureReason } from "@mcode/shared";

export type LinuxUpdatePackageKind = "deb" | "rpm" | "pacman" | "appimage";

export interface LinuxUpdateInstallTarget {
  kind: LinuxUpdatePackageKind;
  /** electron-updater 已完成 SHA-512 校验的下载文件（原始路径，未做 shell 转义） */
  installerPath: string;
  /** 目标版本（manifest version） */
  version: string;
  /** 当前进程可执行文件；系统包安装成功后以它重启 */
  executablePath: string;
  /** AppImage 运行时的 APPIMAGE 绝对路径 */
  appImagePath?: string;
}

export type LinuxUpdateInstallResult =
  | { ok: true; relaunchPath: string; installedVersion?: string }
  | {
      ok: false;
      reason: LinuxUpdateInstallFailureReason;
      /** 诊断信息（写日志用，已截断，不含凭据） */
      detail: string;
      manualCommand?: string;
    };

export interface LinuxCommandResult {
  /** 进程退出码；被信号终止或无法启动时为 null */
  code: number | null;
  stdout: string;
  stderr: string;
  /** 启动失败时的系统错误码，例如 ENOENT */
  errorCode?: string;
  signal?: string | null;
}

export interface LinuxUpdateInstallerDeps {
  runCommand(
    file: string,
    args: readonly string[],
    options: { timeoutMs: number },
  ): Promise<LinuxCommandResult>;
  /** 读取 /proc/self/status；不可读时返回 null */
  readProcessStatus(): Promise<string | null>;
  /** 在净化后的 PATH 与标准系统目录中查找可执行文件，返回绝对路径 */
  findExecutable(name: string): Promise<string | null>;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}

export interface LinuxRelaunchCommand {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface DesktopLinuxUpdateInstallerContract {
  /** 按 resources/package-type 与 APPIMAGE 判定安装形态；与下载文件扩展名不一致时返回 null */
  detectLinuxUpdatePackageKind(input: {
    resourcesPath: string;
    installerPath: string;
    appImagePath?: string;
  }): Promise<LinuxUpdatePackageKind | null>;
  /** 应用仍在运行时完成安装与版本校验；失败不产生任何退出副作用 */
  installLinuxUpdate(
    target: LinuxUpdateInstallTarget,
    deps?: Partial<LinuxUpdateInstallerDeps>,
  ): Promise<LinuxUpdateInstallResult>;
  /** 构造「等待旧进程退出后 exec 新版本」的重启命令，避免 app.relaunch() 继承 NoNewPrivs */
  buildLinuxRelaunchCommand(input: {
    pid: number;
    executablePath: string;
    argv: readonly string[];
    env: NodeJS.ProcessEnv;
  }): LinuxRelaunchCommand;
  /** detached 启动重启命令；同步失败时抛出，调用方回退 app.relaunch() */
  spawnLinuxRelaunch(command: LinuxRelaunchCommand): void;
  /**
   * 安排旧进程退出后启动新版本；当前进程已带 NoNewPrivs 时优先经 `systemd-run --user` 拉起以清除该标志。
   * 调用方随后必须立即 app.exit(0)；同步失败时抛出。
   */
  relaunchLinuxApp(options: {
    executablePath: string;
    argv: readonly string[];
    env: NodeJS.ProcessEnv;
    pid: number;
    logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  }): "systemd-run" | "spawn";
  /** 跨平台重启入口：Linux 打包态走 relaunchLinuxApp（AppImage 重启 $APPIMAGE），其他情况 app.relaunch() */
  relaunchAppPreservingPrivileges(
    appLike: {
      isPackaged: boolean;
      relaunch(options?: { args?: string[]; execPath?: string }): void;
    },
    options?: {
      executablePath?: string;
      logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
    },
  ): void;
}
