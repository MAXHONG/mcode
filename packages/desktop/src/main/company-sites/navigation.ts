import type { WebContents } from "electron";

/** 弹窗和新标签页里允许的网页协议。 */
export function isWebUrl(value: string): boolean {
  return /^https?:$/.test(protocolOf(value));
}

export function protocolOf(value: string): string {
  try {
    return new URL(value).protocol;
  } catch {
    return "";
  }
}

export function isBlankPage(value: string): boolean {
  return value === "" || value === "about:blank";
}

/**
 * 显示给用户看的真实主机名。空白页的网址里没有，但打开它的网站能往里面写任何内容，
 * 所以写那个网站：空白页沿用它的来源。
 */
export function pageHostname(contents: Pick<WebContents, "getURL" | "mainFrame">): string {
  return hostnameOf(contents.getURL()) || hostnameOf(contents.mainFrame.origin);
}

function hostnameOf(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

/**
 * 标签页总是从空白页开始，退出登录时也会先换成空白页。
 * 真正的页面打开后把前面的记录清掉，否则后退会回到白页。
 */
export function dropBlankHistory(contents: WebContents): void {
  const drop = () => {
    const history = contents.navigationHistory;
    const urls = history.getAllEntries().map(({ url }) => url);
    if (!isBlankPage(urls[history.getActiveIndex()] ?? "") && urls.some(isBlankPage)) {
      history.clear();
    }
  };
  contents.on("did-navigate", drop);
  // 打不开时停在错误页，不会有 did-navigate。
  contents.on("did-fail-load", drop);
}

/** 界面发起的导航：第一次打开只能是 https，之后允许 http（公司系统可能跳到内网 http 页面）。 */
export function assertCompanySiteNavigation(guest: Pick<WebContents, "getURL">, url: string): void {
  const protocol = protocolOf(url);
  if (protocol === "https:" || (protocol === "http:" && !isBlankPage(guest.getURL()))) return;
  throw new Error("Company sites only open https pages");
}

/** Electron 的加载错误带完整网址，会被写进主进程输出；只留错误码。 */
export function withoutNavigationUrl(error: unknown): Error {
  const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown };
  return new Error(
    typeof code === "string" ? `${code} (${String(errno)})` : "company site load failed",
  );
}

const SUBFRAME_PROTOCOLS = new Set(["http:", "https:", "about:", "blob:", "data:"]);

/** 页面自己发起的导航。钉钉、飞书的客户端协议也在这里挡住，不唤起客户端。 */
export function guardCompanySiteNavigation(
  contents: WebContents,
  logger: { warn: (...args: unknown[]) => void },
  onPreviewBlocked: () => void,
): void {
  contents.on("will-frame-navigate", (event) => {
    const allowed = event.isMainFrame
      ? isWebUrl(event.url)
      : SUBFRAME_PROTOCOLS.has(protocolOf(event.url));
    if (allowed) return;
    event.preventDefault();
    logger.warn("[company-sites] blocked navigation protocol", { webContentsId: contents.id });
    if (event.isMainFrame && protocolOf(event.url) === "blob:") onPreviewBlocked();
  });
}
