import { COMPANY_SITE_PROFILE, createUuid, isSameCompanySiteDocument } from "@mcode/shared";
import type { CompanySiteOpenRequest, CompanySiteSidePaneTab } from "./contract.js";

export function isCompanySiteTab(tab: { type: string }): tab is CompanySiteSidePaneTab {
  return tab.type === COMPANY_SITE_PROFILE;
}

export function createCompanySiteTab(
  { url, siteId, title }: CompanySiteOpenRequest,
  openerTabId: string | undefined,
): CompanySiteSidePaneTab {
  return {
    id: `${COMPANY_SITE_PROFILE}:${createUuid()}`,
    type: COMPANY_SITE_PROFILE,
    openedAt: Date.now(),
    title: title ?? null,
    initialUrl: url,
    ...(siteId ? { siteId } : {}),
    ...(openerTabId ? { openerTabId } : {}),
  };
}

function showsDocument(tab: CompanySiteSidePaneTab, url: string): boolean {
  const pageUrl = tab.pageUrl ?? tab.initialUrl;
  if (isSameCompanySiteDocument(pageUrl, url)) return true;
  // 链接被平台换成了正式地址；用户自己点去别的页面以后不再算同一个。
  return (
    isSameCompanySiteDocument(tab.initialUrl, url) &&
    tab.landedUrl !== undefined &&
    isSameCompanySiteDocument(tab.landedUrl, pageUrl)
  );
}

/** 已经开着同一个文档的标签页；找到就切过去，不重新加载。 */
export function findCompanySiteTab(
  request: CompanySiteOpenRequest,
  tabs: readonly CompanySiteSidePaneTab[],
): CompanySiteSidePaneTab | undefined {
  const { url, siteId, fromPage } = request;
  if (fromPage) return tabs.find((tab) => (tab.pageUrl ?? tab.initialUrl) === url);
  if (siteId) {
    const own = tabs.find((tab) => tab.siteId === siteId && tab.initialUrl === url);
    if (own) return own;
  }
  // 两条保存的网址可能只有锚点不同，各开各的。
  return tabs.find((tab) => !(siteId && tab.siteId) && showsDocument(tab, url));
}

interface SidePaneTabs {
  tabs: readonly { id: string; type: string }[];
  activeTabId: string;
}

/** 面板里正显示着的公司网址；切换对话、草稿和工作区时要继续显示它。 */
export function getShownCompanySiteTabId(
  state: SidePaneTabs | null,
  collapsed: boolean,
): string | null {
  if (!state || collapsed) return null;
  return (
    state.tabs.find((tab) => tab.id === state.activeTabId && isCompanySiteTab(tab))?.id ?? null
  );
}

/** 资料库里的右侧面板只显示公司网址：当前正好是就用它，否则用标签栏里最靠后的一个。 */
export function resolveLibraryCompanySiteTabId(state: SidePaneTabs | null): string | null {
  const tabs = state?.tabs.filter(isCompanySiteTab) ?? [];
  return (tabs.find((tab) => tab.id === state?.activeTabId) ?? tabs.at(-1))?.id ?? null;
}
