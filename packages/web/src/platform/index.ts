import { MCODE_FEEDBACK_ENABLED } from "@mcode/shared";
import {
  mobilePluginDiscoveryTelemetrySchema,
  resolveLocaleFromLanguageTag,
  toZhOrEnLocale,
  sessionCreateTelemetrySchema,
  type IPlatformService,
  type RemoteTarget,
  type UpdateStatePayload,
  type WebRemoteControlStatus,
} from "@mcode/shared";
import { playTaskNotificationSound } from "@mcode/ui";
import { resolveWebCommunityUrl, resolveWebHelpConfig } from "#src/communityUrl.js";
import type { WebRemoteControlPlatformProxy } from "#src/platform/contract.js";
import { saveBrowserFile } from "#src/platform/saveBrowserFile.js";
export type { WebRemoteControlPlatformProxy } from "#src/platform/contract.js";

async function resolveFeedbackUrl(): Promise<string | undefined> {
  return (await resolveWebHelpConfig()).feedback_url;
}

/** Linux Web 发行版：调用本服务的 /api/web-remote-control/*，由服务端连接手机远控中转。 */
async function requestServerWebRemoteControl<T>(
  action: "status" | "start" | "refresh" | "stop",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api/web-remote-control/${action}`, {
    method: action === "status" ? "GET" : "POST",
    cache: "no-store",
    credentials: "same-origin",
    ...(action === "status"
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }),
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new Error(payload.error || `Web remote control request failed (${response.status})`);
  }
  return payload as T;
}

const WEB_UPDATE_POLL_INTERVAL_MS = 3 * 60 * 1000;
const WEB_UPDATE_PROGRESS_POLL_MS = 1000;

function createWebSelfUpdateBridge(enabledByEnvironment: boolean) {
  let latestState: UpdateStatePayload = { kind: "idle", enabled: false };
  const stateListeners = new Set<(state: UpdateStatePayload) => void>();
  const readyListeners = new Set<(version: string) => void>();
  let pollTimer: number | null = null;
  let progressTimer: number | null = null;
  let supported = enabledByEnvironment;

  const notify = (next: UpdateStatePayload) => {
    const prevKind = latestState.kind;
    latestState = next;
    for (const listener of stateListeners) {
      listener(next);
    }
    if (next.kind === "update-downloaded" && prevKind !== "update-downloaded") {
      for (const listener of readyListeners) {
        listener(next.version);
      }
    }
  };

  const stopProgressPoll = () => {
    if (progressTimer !== null) {
      window.clearInterval(progressTimer);
      progressTimer = null;
    }
  };

  const fetchStatus = async (forceCheck = false): Promise<UpdateStatePayload> => {
    if (!supported) return latestState;
    try {
      const response = await fetch(`/api/web-update/status${forceCheck ? "?check=1" : ""}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) {
        if (response.status === 404) supported = false;
        return latestState;
      }
      const data = (await response.json()) as { state?: UpdateStatePayload };
      if (data.state) {
        if (!data.state.enabled) supported = false;
        notify(data.state);
        if (data.state.kind !== "download-progress") {
          stopProgressPoll();
        }
      }
      return latestState;
    } catch {
      return latestState;
    }
  };

  const ensurePolling = () => {
    if (!supported || pollTimer !== null || typeof window === "undefined") return;
    void fetchStatus(false);
    pollTimer = window.setInterval(() => {
      void fetchStatus(false);
    }, WEB_UPDATE_POLL_INTERVAL_MS);
  };

  const startDownload = async (): Promise<void> => {
    if (!supported) return;
    try {
      const response = await fetch("/api/web-update/apply", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) return;
      const data = (await response.json().catch(() => ({}))) as { state?: UpdateStatePayload };
      if (data.state) notify(data.state);
      stopProgressPoll();
      progressTimer = window.setInterval(() => {
        void fetchStatus(false);
      }, WEB_UPDATE_PROGRESS_POLL_MS);
    } catch {
      // 网络失败时等待下次轮询重试
    }
  };

  const restartAndReload = async (): Promise<void> => {
    if (!supported) return;
    try {
      const response = await fetch("/api/web-update/restart", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) return;
      // 等待父进程 runner.mjs 拉起新版服务并重新监听同一端口，就绪后自动刷新页面。
      const deadline = Date.now() + 30_000;
      const waitReload = async () => {
        while (Date.now() < deadline) {
          await new Promise((r) => window.setTimeout(r, 800));
          try {
            const ping = await fetch("/api/server-info", {
              cache: "no-store",
              credentials: "same-origin",
            });
            if (ping.ok) {
              window.location.reload();
              return;
            }
          } catch {
            // 重启窗口期内连接被拒属正常现象，继续等待
          }
        }
        window.location.reload();
      };
      void waitReload();
    } catch {
      // ignore
    }
  };

  return {
    onUpdateReady: (callback: (version: string) => void) => {
      readyListeners.add(callback);
      ensurePolling();
      return () => {
        readyListeners.delete(callback);
      };
    },
    onUpdateStateChanged: (callback: (state: UpdateStatePayload) => void) => {
      stateListeners.add(callback);
      ensurePolling();
      return () => {
        stateListeners.delete(callback);
      };
    },
    getUpdateState: () => {
      ensurePolling();
      return fetchStatus(false);
    },
    downloadUpdate: () => startDownload(),
    quitAndInstallUpdate: () => restartAndReload(),
  };
}

export function createWebPlatform(options?: {
  externalWebRemoteControlProxy?: WebRemoteControlPlatformProxy;
  /** Mcode：Linux Web 发行版由服务端发起手机扫码远控（/api/server-info 声明 webRemoteControl）。 */
  serverWebRemoteControl?: boolean;
  /** Mcode：Linux Web 发行版账号密码登录。 */
  webAccount?: IPlatformService["webAccount"];
}): IPlatformService {
  const platformProxy = options?.externalWebRemoteControlProxy;
  const serverWebRemoteControl = options?.serverWebRemoteControl === true && !platformProxy;
  const webUpdateBridge = createWebSelfUpdateBridge(!platformProxy);

  return {
    ...(options?.webAccount ? { webAccount: options.webAccount } : {}),
    supportsWebRemoteControl: serverWebRemoteControl,
    canSelectFilePath: false,
    canOpenLocalFiles: false,
    saveFile: saveBrowserFile,
    // Web 端无法打开系统目录选择框
    selectDirectory: () => Promise.resolve(null),
    // Web 端无法打开系统文件选择框
    selectFile: () => Promise.resolve(null),
    selectFiles: () => Promise.resolve([]),
    getPathForFile: () => null,
    createTempTextAttachment: (payload) =>
      platformProxy
        ? platformProxy.requestPlatformMethod("createTempTextAttachment", payload)
        : Promise.reject(new Error("Temporary text attachments require a desktop host")),
    onRemoteConnectionLog: () => () => {},
    onRemoteSessionClosed: () => () => {},
    // Web 端无多窗口管理
    activateOrSetWorkspace: () => Promise.resolve({ activated: false }),
    // Bugfix: Web 远程控制模式虽然复用了 web UI，但它背后其实挂着 desktop。
    // 之前这里仍然走普通 web 的 `/api/connect-remote`，既不能命中 desktop main，
    // 也拿不到 remote session 的 MessagePort，结果看起来像“支持”，实际必然失败。
    // 先显式拒绝，避免用户沿着错误链路继续排查；后续如果要支持，需要单独补 remote session 注入协议。
    async connectRemote(
      options: RemoteTarget,
      _requestId?: string,
      _context?: {
        workspacePath: string;
        workspaceIdentity?: string;
        connectTrigger?: import("@mcode/shared").RemoteWorkspaceConnectTrigger;
      },
    ) {
      if (platformProxy) {
        return {
          success: false,
          error: `Remote connect is not supported in Web remote control mode yet: ${options.kind}`,
        };
      }

      // TODO(web-remote-workspace): 普通 Web 模式先只保证 server 本地工作区可用。
      // 之前这里虽然能打开 ?remote=<id> 新标签页，但远程 WebSocket 只暴露部分 service，
      // 与 Root/RemoteServiceAccess 需要的完整 accessor 不匹配，最终会在项目向导或首屏卡住。
      return {
        success: false,
        error: `Remote connect is not supported in Web mode yet: ${options.kind}`,
      };
    },
    cancelPendingRemoteConnection: (_requestId?: string) => Promise.resolve(),
    // 普通 Web 不作为远控发起端；Linux Web 发行版由服务端连接中转发起。
    startWebRemoteControl: (context) =>
      serverWebRemoteControl
        ? requestServerWebRemoteControl("start", { initialTaskId: context.initialTaskId })
        : Promise.reject(new Error("Web remote control can only be started from desktop")),
    stopWebRemoteControl: () =>
      serverWebRemoteControl
        ? requestServerWebRemoteControl<unknown>("stop").then(() => undefined)
        : Promise.resolve(),
    getWebRemoteControlStatus: () =>
      serverWebRemoteControl
        ? requestServerWebRemoteControl<WebRemoteControlStatus>("status")
        : Promise.resolve<WebRemoteControlStatus>({
            status: "idle",
          }),
    disposeRemoteSession: () => Promise.resolve(),
    isDockerAvailable: () =>
      platformProxy
        ? platformProxy.requestPlatformMethod("isDockerAvailable")
        : Promise.resolve(false),
    listWSLDistros: () =>
      platformProxy ? platformProxy.requestPlatformMethod("listWSLDistros") : Promise.resolve([]),
    listDockerContainers: () =>
      platformProxy
        ? platformProxy.requestPlatformMethod("listDockerContainers")
        : Promise.resolve([]),
    listSSHConfigAliases: () =>
      platformProxy
        ? platformProxy.requestPlatformMethod("listSSHConfigAliases")
        : Promise.resolve([]),
    loadMcpFromUserDirectory: (payload) =>
      platformProxy
        ? platformProxy.requestPlatformMethod("loadMcpFromUserDirectory", payload)
        : Promise.resolve({ servers: [] }),
    saveMcpToUserDirectory: (payload) =>
      platformProxy
        ? platformProxy.requestPlatformMethod("saveMcpToUserDirectory", payload)
        : Promise.resolve({
            success: false,
            error: "MCP native directory management requires a desktop attachment",
          }),
    migrateLegacyCommonMcp: (payload) =>
      platformProxy
        ? platformProxy.requestPlatformMethod("migrateLegacyCommonMcp", payload)
        : Promise.resolve({
            servers: {},
            totalCount: 0,
            importedCount: 0,
            skippedCount: 0,
          }),
    openExternal: (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    openFeedback: async () => {
      // Mcode：反馈功能关闭，不跳转到上游远端配置下发的反馈表单。
      if (!MCODE_FEEDBACK_ENABLED) return;
      const feedbackUrl = await resolveFeedbackUrl();
      if (!feedbackUrl) {
        return;
      }
      window.open(feedbackUrl, "_blank", "noopener,noreferrer");
    },
    openCommunity: async () => {
      // openCommunity() 不带参数；McodeIntlProvider 会把当前界面语言同步到 <html lang>，
      // 这里按界面语言解析，再收敛成中/英（社群链接只配了中英）。以前要求 lang 精确等于 "en-US"，
      // Web+Server 的 index.html 是 lang="en"，英/日/俄/韩都会被当成中文。
      const locale = toZhOrEnLocale(resolveLocaleFromLanguageTag(document.documentElement.lang));
      const communityUrl = await resolveWebCommunityUrl(locale);
      if (!communityUrl) {
        return;
      }
      window.open(communityUrl, "_blank", "noopener,noreferrer");
    },
    canOpenCommunity: async (locale) => {
      const communityUrl = await resolveWebCommunityUrl(locale);
      return typeof communityUrl === "string" && communityUrl.length > 0;
    },
    openInFileManager: () =>
      Promise.resolve({ success: false, error: "Not supported in web mode" }),
    openExternalFile: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    registerOAuthState: (_payload) => {},
    onOAuthCallback: () => () => {},
    onPaymentCallback: () => () => {},
    onShareImport: () => () => {},
    notifyRendererReady: () => {},
    reportTelemetryEvent: async (event) => {
      // 手机只开放 session_create 和插件发现事件；管理结果仍由 Desktop Host 唯一上报。
      const parsed = sessionCreateTelemetrySchema
        .or(mobilePluginDiscoveryTelemetrySchema)
        .safeParse(event);
      if (parsed.success) platformProxy?.reportTelemetryEvent?.(parsed.data);
    },
    reportArmsCustomEvent: () => Promise.resolve(),
    showTaskNotification: (payload) => {
      if (document.hasFocus()) {
        return;
      }

      if (
        typeof window.Notification === "undefined" ||
        window.Notification.permission !== "granted"
      ) {
        return;
      }

      try {
        new window.Notification(payload.title, {
          body: payload.body,
          silent: true,
        });
        void playTaskNotificationSound();
      } catch {
        // 浏览器通知不可用时静默忽略，避免打断主流程
      }
    },
    // Web 端不需要跨窗口 tab 管理
    syncWindowTabs: () => {},
    // Web 端没有宿主层 Dock / 任务栏徽标，保持空实现以兼容统一平台接口
    syncWindowUnreadCount: () => {},
    syncActiveTaskSession: () => {},
    onFocusTab: () => () => {},
    onNewTab: () => () => {},
    onCloseActiveContextRequest: () => () => {},
    onOpenBrowserUrl: () => () => {},
    onNewTask: () => () => {},
    onOpenWorkspace: () => () => {},
    onWindowFullscreenChanged: () => () => {},
    onTaskNotificationClick: () => () => {},
    exportLogs: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    captureWindowScreenshot: () => Promise.resolve(null),
    importChromeBrowserData: (_options) =>
      Promise.resolve({
        success: false,
        cookies: { imported: 0, skipped: 0, failed: 0 },
        localStorage: {
          originsImported: 0,
          entriesImported: 0,
          originsSkipped: 0,
          originsFailed: 0,
        },
        error: "chrome_import_not_supported" as const,
      }),
    clearEmbeddedBrowserData: () =>
      Promise.resolve({ success: false, error: "Not supported in web mode" }),
    // Linux Web 发行版通过 /api/web-update/* 支持每 3 分钟自动检测与点击在线升级重启。
    onUpdateReady: webUpdateBridge.onUpdateReady,
    onUpdateCheckResult: () => () => {},
    onUpdateStateChanged: webUpdateBridge.onUpdateStateChanged,
    getUpdateState: webUpdateBridge.getUpdateState,
    downloadUpdate: webUpdateBridge.downloadUpdate,
    cancelUpdateDownload: () => Promise.resolve(),
    getDesktopSessionActivity: () => Promise.resolve({ runningAgentSessionCount: 0 }),
    getDesktopZoomLevel: () => Promise.resolve({ zoomLevel: 0 }),
    onDesktopZoomLevelChanged: () => () => {},
    onPostUpdateReleaseNotes: () => () => {},
    acknowledgePostUpdateReleaseNotes: () => Promise.resolve(),
    skipUpdateVersion: () => Promise.resolve(),
    quitAndInstallUpdate: webUpdateBridge.quitAndInstallUpdate,
    getInstalledEditors: () => Promise.resolve([]),
    getFileApplications: () => Promise.resolve([]),
    openFileWithApplication: () => Promise.resolve({ success: false, error: "not_supported" }),
    openInEditor: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    executeDesktopCommand: () => Promise.resolve(),
    setApplicationLocale: (_locale) => Promise.resolve(),
    setTitleBarTheme: () => Promise.resolve(),
    getDeviceId: () => {
      const nav = globalThis.navigator as Navigator & { platform?: string };
      const platform = nav?.platform ?? "";
      const screenWidth = globalThis.screen?.width;
      const screenHeight = globalThis.screen?.height;
      const colorDepth = globalThis.screen?.colorDepth;
      const parts = [
        platform,
        screenWidth !== undefined ? String(screenWidth) : "",
        screenHeight !== undefined ? String(screenHeight) : "",
        colorDepth !== undefined ? String(colorDepth) : "",
      ];
      return parts.filter(Boolean).join("|");
    },
  };
}
