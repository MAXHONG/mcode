import { useCallback, useEffect, useRef, useState } from "react";
import { isSameCompanySiteDocument, type CompanySite, type IPlatformService } from "@mcode/shared";
import { isCertificateBrowserLoadErrorCode, safeWebviewCall } from "@/embeddedBrowserHelpers.js";
import { logger } from "@/logger.js";
import { isSignInPage } from "./companySitePage.js";
import type { CompanySitePageChange, CompanySiteSidePaneTab } from "./contract.js";

const BLANK_URL = "about:blank";
const ERR_FAILED = -2;
const ERR_ABORTED = -3;

export type CompanySiteFailure =
  | { kind: "load" | "certificate"; detail: string }
  /** 网站没有返回可以显示的页面，如 204。 */
  | { kind: "empty" }
  | { kind: "crashed" }
  /** 网页调用 window.close()。浏览器会忽略，这里页面真的没有了。 */
  | { kind: "closed" };

interface CompanySiteGuestState {
  /** 现在的网址；还没打开任何页面时是空字符串。 */
  url: string;
  /** 现在停在登录页上。 */
  signingIn: boolean;
  /** 现在这一页是什么时候打开的。 */
  loadedAt: number | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  webContentsId?: number;
  failure: CompanySiteFailure | null;
}

const INITIAL_STATE: CompanySiteGuestState = {
  url: "",
  signingIn: false,
  loadedAt: null,
  loading: true,
  canGoBack: false,
  canGoForward: false,
  failure: null,
};

/**
 * 公司网址页面的加载和状态。
 * 只用 webview 自带的事件：不上报给 main 的浏览器管理（那里会拒绝登记这个分区），也不注入脚本、不截图。
 */
export function useCompanySiteGuest({
  tab,
  platform,
  savedSites,
  onPageChange,
  onDownloadOnly,
  signIn = false,
}: {
  tab: Pick<CompanySiteSidePaneTab, "id" | "initialUrl" | "pageUrl" | "landedUrl">;
  platform: IPlatformService;
  savedSites: readonly CompanySite[];
  onPageChange: (change: CompanySitePageChange) => void;
  /** 还没打开过任何页面，内容就直接变成了下载。 */
  onDownloadOnly: () => void;
  /** 登录窗口里的官方登录页，见 browserViewLoadUrl。 */
  signIn?: boolean;
}) {
  const [webview, setWebview] = useState<ElectronWebviewTag | null>(null);
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState(INITIAL_STATE);
  const latestRef = useRef({ savedSites, onPageChange, onDownloadOnly });
  latestRef.current = { savedSites, onPageChange, onDownloadOnly };
  // main 要求第一次打开必须是 https；页面后来自己跳到 http 时，重建只能从原来的网址开始。
  const resumeUrlRef = useRef(tab.pageUrl?.startsWith("https:") ? tab.pageUrl : tab.initialUrl);
  const landedRef = useRef(tab.landedUrl !== undefined);
  const reportedUrlRef = useRef(tab.pageUrl);
  // 每个页面节点只由我们打开一次，之后都是页面自己的跳转。
  const startedRef = useRef<ElectronWebviewTag | null>(null);
  // 真正显示过页面的节点；空白页和打不开时的错误页不算。
  const openedRef = useRef<ElectronWebviewTag | null>(null);
  // 加载结果和页面事件走两条路，谁先到不一定，所以记下来，等页面停下时再看一次。
  const abortedRef = useRef(false);

  const load = useCallback(
    async (target: ElectronWebviewTag, url: string) => {
      abortedRef.current = false;
      try {
        await platform.browserViewLoadUrl?.({
          webContentsId: target.getWebContentsId(),
          url,
          signIn,
        });
      } catch (error) {
        const detail = /ERR_[A-Z_]+/.exec(String(error))?.[0] ?? "";
        // 页面自己跳走、变成下载或没有返回内容时，加载以“中止”结束。显示过页面的，原来的页面还在；
        // 没显示过的先说明没有页面，不能一直转圈。下载通知比这里晚到，到了再关掉标签页。
        const aborted = detail === "ERR_ABORTED" || detail === "ERR_FAILED";
        if (aborted && openedRef.current === target) return;
        abortedRef.current = aborted;
        setState((current) => ({
          ...current,
          loading: false,
          failure: current.failure ?? (aborted ? { kind: "empty" } : { kind: "load", detail }),
        }));
      }
    },
    [platform, signIn],
  );

  useEffect(() => {
    if (!webview) return;
    const downloads = new Set<string>();
    const webContentsId = () => safeWebviewCall(() => webview.getWebContentsId(), -1);

    const sync = ({ replaced = false } = {}) => {
      const url = safeWebviewCall(() => webview.getURL(), "");
      const navigation = {
        canGoBack: safeWebviewCall(() => webview.canGoBack(), false),
        canGoForward: safeWebviewCall(() => webview.canGoForward(), false),
      };
      // 退出登录时 main 会先把页面切到空白再重新加载，中间这一下不算换了页面。
      if (!url || url === BLANK_URL) {
        setState((current) => ({ ...current, ...navigation }));
        return;
      }
      if (url.startsWith("https:")) resumeUrlRef.current = url;
      const signingIn = isSignInPage(url, {
        openedUrl: tab.initialUrl,
        landed: landedRef.current,
        savedSites: latestRef.current.savedSites,
      });
      // 网页自己在页面里换到另一篇，不会触发整页加载；只换了锚点的还是同一页。
      setState((current) => ({
        ...current,
        ...navigation,
        url,
        signingIn,
        loadedAt:
          replaced || !isSameCompanySiteDocument(current.url, url) ? Date.now() : current.loadedAt,
      }));
      if (signingIn || reportedUrlRef.current === url) return;
      reportedUrlRef.current = url;
      latestRef.current.onPageChange({
        pageUrl: url,
        ...(landedRef.current ? {} : { landedUrl: url }),
      });
    };
    const handleNavigate = (event: ElectronWebviewNavigationEvent) => {
      if (event.url !== BLANK_URL) openedRef.current = webview;
      sync({ replaced: true });
    };
    const handleNavigateInPage = () => sync();
    const handleDomReady = () => {
      if (startedRef.current === webview) return;
      setState((current) => ({ ...current, webContentsId: webContentsId() }));
    };
    const handleStartLoading = () => {
      downloads.clear();
      setState((current) => ({ ...current, loading: true, failure: null }));
    };
    const handleStopLoading = () => {
      // 等空白页完全停下来再打开。早一点的话，空白页的“加载完成”会被当成这次加载的结果，
      // 网站没有返回内容时就一直转圈。
      if (startedRef.current !== webview) {
        startedRef.current = webview;
        void load(webview, resumeUrlRef.current);
        return;
      }
      const empty = abortedRef.current && openedRef.current !== webview;
      setState((current) => ({
        ...current,
        loading: false,
        failure: current.failure ?? (empty ? { kind: "empty" } : null),
      }));
      sync();
      // 第一次停在正式页面之后，再换地址就是用户自己点的了。
      const url = safeWebviewCall(() => webview.getURL(), "");
      if (url && url === reportedUrlRef.current) landedRef.current = true;
    };
    const handleTitle = (event: ElectronWebviewTitleEvent) =>
      latestRef.current.onPageChange({ title: event.title });
    const handleFailLoad = (event: ElectronWebviewDidFailLoadEvent) => {
      if (!event.isMainFrame || event.errorCode === ERR_ABORTED) return;
      if (event.errorCode === ERR_FAILED && downloads.has(event.validatedURL)) return;
      if (event.validatedURL.startsWith("https:")) resumeUrlRef.current = event.validatedURL;
      setState((current) => ({
        ...current,
        loading: false,
        failure: {
          kind: isCertificateBrowserLoadErrorCode(event.errorCode) ? "certificate" : "load",
          detail: event.errorDescription,
        },
      }));
    };
    const handleGone = (event: ElectronWebviewRenderProcessGoneEvent) => {
      if (event.details.reason === "clean-exit") return;
      logger.warn("[company-sites] 页面进程退出", {
        tabId: tab.id,
        reason: event.details.reason,
        exitCode: event.details.exitCode,
      });
      setState((current) => ({ ...current, loading: false, failure: { kind: "crashed" } }));
    };
    const handleClose = () =>
      setState((current) => ({ ...current, loading: false, failure: { kind: "closed" } }));
    const stopDownloads = platform.onBrowserViewDownloadStarted?.((payload) => {
      if (payload.webContentsId !== webContentsId()) return;
      if (openedRef.current !== webview) {
        latestRef.current.onDownloadOnly();
        return;
      }
      payload.urls.forEach((url) => downloads.add(url));
    });

    webview.addEventListener("dom-ready", handleDomReady);
    webview.addEventListener("did-start-loading", handleStartLoading);
    webview.addEventListener("did-stop-loading", handleStopLoading);
    webview.addEventListener("did-navigate", handleNavigate);
    webview.addEventListener("did-navigate-in-page", handleNavigateInPage);
    webview.addEventListener("page-title-updated", handleTitle);
    webview.addEventListener("did-fail-load", handleFailLoad);
    webview.addEventListener("render-process-gone", handleGone);
    webview.addEventListener("close", handleClose);
    return () => {
      stopDownloads?.();
      webview.removeEventListener("dom-ready", handleDomReady);
      webview.removeEventListener("did-start-loading", handleStartLoading);
      webview.removeEventListener("did-stop-loading", handleStopLoading);
      webview.removeEventListener("did-navigate", handleNavigate);
      webview.removeEventListener("did-navigate-in-page", handleNavigateInPage);
      webview.removeEventListener("page-title-updated", handleTitle);
      webview.removeEventListener("did-fail-load", handleFailLoad);
      webview.removeEventListener("render-process-gone", handleGone);
      webview.removeEventListener("close", handleClose);
    };
  }, [load, platform, tab.id, tab.initialUrl, webview]);

  const run = (action: (target: ElectronWebviewTag) => void) => () => {
    if (webview) safeWebviewCall(() => action(webview), undefined);
  };
  const retry = () => {
    const gone = state.failure?.kind === "crashed" || state.failure?.kind === "closed";
    if (!gone && webview) {
      void load(webview, resumeUrlRef.current);
      return;
    }
    // 页面已经没了，只能换一个新的页面节点。
    setState(INITIAL_STATE);
    setGeneration((current) => current + 1);
  };

  return {
    state,
    generation,
    webviewRef: setWebview,
    goBack: run((target) => target.goBack()),
    goForward: run((target) => target.goForward()),
    open: (url: string) => {
      if (url.startsWith("https:")) resumeUrlRef.current = url;
      retry();
    },
    reload: state.failure?.kind === "closed" ? retry : run((target) => target.reload()),
    retry,
  };
}
