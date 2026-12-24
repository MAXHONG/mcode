import {
  BrowserWindow,
  shell,
  type DownloadItem,
  type Event,
  type HandlerDetails,
  type WebContents,
} from "electron";
import { COMPANY_SITE_PROFILE, PlatformChannels, type Locale } from "@mcode/shared";
import { installEmbeddedBrowserBluetoothDeviceGuard } from "@desktop/main/embeddedBrowserBluetoothGuard.js";
import type { EmbeddedBrowserPermissionPromptRequest } from "@desktop/main/embeddedBrowserPermissionPolicy.js";
import { getEmbeddedBrowserDevicePicker } from "@desktop/main/embeddedBrowserPermissionUiBridge.js";
import { companySitesSession } from "./contents.js";
import type { CompanySiteLogger } from "./contract.js";
import {
  guardCompanySiteNavigation,
  isBlankPage,
  isWebUrl,
  pageHostname,
  protocolOf,
} from "./navigation.js";
import { showPreviewBlocked } from "./previewNotice.js";
import { withoutOrigin } from "./privateLogger.js";

/** 一个标签页最多同时开这么多小窗口，防止页面不停地弹。 */
const MAX_POPUPS_PER_GUEST = 4;
const MIN_POPUP_SIZE = { width: 360, height: 320 };
/** 点击之后网页可能先请求再打开，时间和 Chromium 的用户激活一样长。 */
const USER_INPUT_LIFETIME_MS = 5_000;

interface PopupOwner {
  /** 右侧面板里的公司网址页面，或登录窗口里的官方登录页；小窗口再开的小窗口也归它。 */
  guest: WebContents;
  host: BrowserWindow;
  getLocale: () => Locale;
}

const popupOwners = new Map<BrowserWindow, PopupOwner>();

/** 小窗口不是应用窗口：菜单命令、通知和深链都要落到它所属的主窗口。不是小窗口时返回 null。 */
export function companySitePopupHost(win: BrowserWindow): BrowserWindow | null {
  return popupOwners.get(win)?.host ?? null;
}

/** 页面节点不会挪作他用，所以标记以后不取消。 */
const signInGuests = new WeakSet<WebContents>();

/** 登录窗口里的官方登录页。它没有右侧标签页可开，新标签页也用小窗口。 */
export function markCompanySiteSignIn(guest: WebContents): void {
  signInGuests.add(guest);
}

/** 登录窗口里的官方登录页，或它开出的小窗口。 */
export function isCompanySiteSignIn(contents: WebContents): boolean {
  const popup = [...popupOwners].find(([win]) => win.webContents === contents);
  return signInGuests.has(popup ? popup[1].guest : contents);
}

/** 正在等用户答复的询问数；最后一个答完才把小窗口放回前面。 */
const pendingPrompts = new Map<BrowserWindow, number>();

/** 小窗口里没有界面能显示权限询问：改到它所属的标签页上问，问完再回到小窗口。 */
export async function promptOnOwnerTab<T>(
  request: EmbeddedBrowserPermissionPromptRequest,
  contents: WebContents,
  prompt: (request: EmbeddedBrowserPermissionPromptRequest) => Promise<T>,
): Promise<T> {
  const popup = [...popupOwners].find(([win]) => win.webContents === contents);
  if (!popup) return prompt(request);
  const [win, { guest, host }] = popup;
  // 子窗口总是盖在主窗口上面，不解除关系的话会挡住询问。
  win.setParentWindow(null);
  if (host.isMinimized()) host.restore();
  host.show();
  host.moveTop();
  pendingPrompts.set(win, (pendingPrompts.get(win) ?? 0) + 1);
  try {
    return await prompt({
      ...request,
      hostWebContentsId: host.webContents.id,
      guestWebContentsId: guest.id,
      fromCompanySitePopup: true,
    });
  } finally {
    const remaining = (pendingPrompts.get(win) ?? 1) - 1;
    if (remaining > 0) {
      pendingPrompts.set(win, remaining);
    } else {
      pendingPrompts.delete(win);
      if (!win.isDestroyed() && !host.isDestroyed()) {
        win.setParentWindow(host);
        win.focus();
      }
    }
  }
}

export function closeCompanySitePopups(): void {
  for (const win of popupOwners.keys()) win.destroy();
}

type PopupDecision = "child-window" | "new-tab" | "system-browser" | "deny";

function decidePopup(
  { url, disposition, features, postBody }: HandlerDetails,
  signingIn: boolean,
): PopupDecision {
  // 登录库常先开空白页再跳转，需要保留 window.opener，所以必须是真正的子窗口。
  if (isBlankPage(url)) return "child-window";
  if (!isWebUrl(url)) return "deny";
  if (postBody || (disposition === "new-window" && features)) return "child-window";
  // Ctrl/Cmd 点击沿用内置浏览器的习惯。http 页面不进公司网址分区：首次打开只允许 https。
  if (disposition === "background-tab" || protocolOf(url) === "http:") return "system-browser";
  // 有的公司登录页在新标签页里打开；交给系统浏览器的话，登录结果回不到这个分区。
  return signingIn ? "child-window" : "new-tab";
}

function adoptPopup(
  win: BrowserWindow,
  owner: PopupOwner,
  logger: Pick<CompanySiteLogger, "warn">,
): void {
  popupOwners.set(win, owner);
  const contents = win.webContents;
  const close = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  // 只用来下载的小窗口（如提交表单导出文件）没有页面可看。保存窗口挂在它上面，
  // 所以等用户选好位置或取消以后再关。
  const closeAfterDownload = (_event: Event, item: DownloadItem, source: WebContents) => {
    if (source !== contents || !isBlankPage(contents.getURL())) return;
    item.on("updated", () => {
      if (item.getSavePath()) close();
    });
    item.once("done", close);
  };
  const session = companySitesSession();
  session.on("will-download", closeAfterDownload);
  owner.guest.once("destroyed", close);
  win.once("closed", () => {
    popupOwners.delete(win);
    owner.guest.off("destroyed", close);
    session.off("will-download", closeAfterDownload);
  });
  if (process.platform !== "darwin") win.removeMenu();
  // 页面能指定窗口的大小和位置，打开以后也能再改；都放回主窗口中间，不让它开到屏幕外或小到看不见。
  const place = (size: { width: number; height: number }) => {
    if (owner.host.isDestroyed()) return;
    const host = owner.host.getBounds();
    const width = Math.min(Math.max(size.width, MIN_POPUP_SIZE.width), host.width);
    const height = Math.min(Math.max(size.height, MIN_POPUP_SIZE.height), host.height);
    win.setBounds({
      x: Math.round(host.x + (host.width - width) / 2),
      y: Math.round(host.y + (host.height - height) / 2),
      width,
      height,
    });
  };
  place(win.getBounds());
  contents.on("content-bounds-updated", (event, bounds) => {
    event.preventDefault();
    place(bounds);
  });
  // 没有地址栏，标题只显示真实主机名，不让页面用标题冒充别的网站。
  win.on("page-title-updated", (event) => event.preventDefault());
  const showHost = () => win.setTitle(pageHostname(contents));
  showHost();
  contents.on("did-navigate", showHost);
  // 不处理时，页面的离开提示会让这个窗口关不掉。
  contents.on("will-prevent-unload", (event) => event.preventDefault());
  installCompanySiteContents(contents, owner, logger);
}

/**
 * 网页脚本不用点击就能要求打开系统浏览器，那里多半登录着用户的账号，可能被骗着同意别人的授权。
 * 所以要刚点过或按过键，一次最多打开一个；和网页自己开窗口的规则一样，换了页面就不算。
 */
function trackUserInput(contents: WebContents): () => boolean {
  let lastInputAt = Number.NEGATIVE_INFINITY;
  const forget = () => {
    lastInputAt = Number.NEGATIVE_INFINITY;
  };
  const rememberOn = (expected: string) => (_event: Event, input: { type: string }) => {
    if (input.type === expected) lastInputAt = performance.now();
  };
  // 钉钉的登录框常嵌在公司网页的框架里。input-event 收不到别的网站的框架里的点击，只留给触屏用。
  contents.on("before-mouse-event", rememberOn("mouseDown"));
  contents.on("before-input-event", rememberOn("keyDown"));
  contents.on("input-event", rememberOn("touchStart"));
  contents.on("did-navigate", forget);
  return () => {
    const recent = performance.now() - lastInputAt < USER_INPUT_LIFETIME_MS;
    forget();
    return recent;
  };
}

/** 标签页和它开出的小窗口用同一套规则。 */
export function installCompanySiteContents(
  contents: WebContents,
  owner: PopupOwner,
  logger: Pick<CompanySiteLogger, "warn">,
): void {
  const notifyPreviewBlocked = () => void showPreviewBlocked(contents, owner.host, owner.getLocale);
  guardCompanySiteNavigation(contents, logger, notifyPreviewBlocked);
  // 不监听时 Electron 会直接把第一个蓝牙设备交给页面。
  installEmbeddedBrowserBluetoothDeviceGuard(contents, withoutOrigin(logger.warn), {
    devicePicker: getEmbeddedBrowserDevicePicker(),
    hostWebContentsId: owner.host.webContents.id,
  });
  contents.on("did-create-window", (win) => adoptPopup(win, owner, logger));
  const takeUserInput = trackUserInput(contents);
  contents.setWindowOpenHandler((details) => {
    const decision = decidePopup(details, signInGuests.has(owner.guest));
    if (decision === "child-window") {
      const open = [...popupOwners.values()].filter(({ guest }) => guest === owner.guest).length;
      if (open < MAX_POPUPS_PER_GUEST) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            parent: owner.host,
            // 页面能用 features 指定窗口外观和行为，这些全部写死；大小在 adoptPopup 里限制。
            modal: false,
            minWidth: 0,
            minHeight: 0,
            maxWidth: 0,
            maxHeight: 0,
            resizable: true,
            movable: true,
            show: true,
            frame: true,
            titleBarStyle: "default",
            transparent: false,
            opacity: 1,
            alwaysOnTop: false,
            fullscreen: false,
            kiosk: false,
            focusable: true,
            closable: true,
            skipTaskbar: false,
            title: "",
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              nodeIntegrationInSubFrames: false,
              webviewTag: false,
              webSecurity: true,
            },
          },
        };
      }
    } else if (decision === "new-tab") {
      if (!owner.host.isDestroyed()) {
        owner.host.webContents.send(PlatformChannels.OpenBrowserUrl, {
          url: details.url,
          disposition: details.disposition,
          profile: COMPANY_SITE_PROFILE,
        });
      }
      return { action: "deny" };
    } else if (decision === "system-browser" && takeUserInput()) {
      void shell.openExternal(details.url).catch(() => {
        logger.warn("[company-sites] failed to open in system browser");
      });
      return { action: "deny" };
    }
    logger.warn("[company-sites] blocked popup", { webContentsId: contents.id });
    if (protocolOf(details.url) === "blob:") notifyPreviewBlocked();
    return { action: "deny" };
  });
}
