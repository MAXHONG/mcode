import type { ElectronReleaseChannel, Locale } from "./protocol.js";

export interface PostUpdateReleaseNotesPayload {
  version: string;
  title: string;
  markdown: string;
  releaseDate?: string;
  releaseNotesByLocale?: Partial<Record<Locale, { title: string; markdown: string }>>;
}

/**
 * 用户从菜单手动点击"检查更新"后，main 进程回传给 renderer 的结果。
 * Renderer 根据 kind 展示对应的 toast；不要与启动时的自动 check 混用。
 */
export type UpdateCheckResultPayload =
  | { kind: "up-to-date"; currentVersion: string }
  | {
      kind: "available";
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | { kind: "downloading"; version: string }
  | { kind: "already-downloading"; version: string; progress: string }
  | { kind: "ready"; version: string }
  | { kind: "dev-skipped" }
  | { kind: "error"; message: string };

/**
 * Linux 安装失败原因（spec：docs/desktop/linux-update-install-first.md）。
 * renderer 按原因选择用户可执行的提示与按钮，不解析错误文本。
 */
export type LinuxUpdateInstallFailureReason =
  /** 用户关闭了系统授权窗口（pkexec 126） */
  | "cancelled"
  /** 系统拒绝授权：密码错误、非管理员用户或策略拒绝（pkexec 127） */
  | "not-authorized"
  /** 没有可用的图形授权程序（polkit agent / pkexec 缺失） */
  | "no-agent"
  /** 当前进程带 NoNewPrivs（旧版 app.relaunch 拉起），内核禁止提权；需完全退出后从启动器重开 */
  | "restart-required"
  /** 包管理器执行失败（锁被占用、依赖冲突等） */
  | "package-manager"
  /** 安装命令返回成功，但系统中已安装版本不是目标版本 */
  | "verification"
  /** AppImage 所在目录不可写，无法替换文件 */
  | "appimage-not-writable"
  /** 新版本已安装，但退出被数据迁移/退出确认推迟；再次点击只需重启 */
  | "installed-restart-pending"
  | "unknown";

/** update-downloaded 阶段的安装前/安装中提示状态。 */
export type UpdateInstallVerificationState =
  | { kind: "verifying" | "invalid" | "unavailable" | "installing" }
  | {
      kind: "install-failed";
      reason: LinuxUpdateInstallFailureReason;
      /** 可复制到终端手动安装的命令（仅 Linux 系统包） */
      manualCommand?: string;
    };

/**
 * 桌面自动更新器的持续状态，用于同步原生菜单和 Windows 自绘标题栏菜单。
 */
export type UpdateStatePayload =
  | { kind: "idle"; enabled: boolean }
  | { kind: "checking"; enabled: boolean }
  | {
      kind: "update-available";
      enabled: boolean;
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | {
      kind: "download-progress";
      enabled: boolean;
      progress: string;
      transferredBytes?: number;
      totalBytes?: number;
      version?: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | {
      kind: "update-downloaded";
      enabled: boolean;
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
      installVerification?: UpdateInstallVerificationState;
    };
