import type { COMPANY_SITE_PROFILE, CompanySite } from "@mcode/shared";

/**
 * company-sites-ui 对外契约：公司网址的打开入口、右侧面板标签页和设置。
 * 规则见 docs/browser-use/2026-12-23-company-sites-spec.md。
 */

/**
 * 右侧面板里的公司网址标签页。
 * 单独一种类型，不复用 "browser"：AI 接管、最近访问、缩略图、最近关闭都按类型处理，这种标签页天然不在其中。
 * 网址和标题只在内存里，不进日志、不落盘。
 */
export interface CompanySiteSidePaneTab {
  id: string;
  type: typeof COMPANY_SITE_PROFILE;
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  title?: string | null;
  /** 打开时的网址。 */
  initialUrl: string;
  /** 从保存的网址打开时是哪一条。 */
  siteId?: string;
  /** 现在所在的页面；登录页不算。 */
  pageUrl?: string;
  /** 第一次打开后停下的页面。平台会把分享链接换成正式地址，靠它认出是同一个文档。 */
  landedUrl?: string;
  /** 打开它时正显示的标签页；内容直接变成下载时关掉它，回到这里。 */
  openerTabId?: string;
}

export type CompanySitePageChange = Partial<
  Pick<CompanySiteSidePaneTab, "title" | "pageUrl" | "landedUrl">
>;

export interface CompanySiteOpenRequest {
  url: string;
  siteId?: string;
  /** 页面标题出来之前显示的名称。 */
  title?: string;
  /** 页面自己打开的新标签页：只有网址完全相同才切过去，避免把参数里的文档编号当成同一个。 */
  fromPage?: boolean;
}

/** 用户点击公司网址时的入口。AI、插件和页面脚本触发的打开不走这里。 */
export interface CompanySiteLinks {
  sites: readonly CompanySite[];
  /** 手机远控读不到也改不了保存的网址。 */
  canManageSites: boolean;
  isCompanySite(url: string): boolean;
  /** 不是公司网址时返回 false，调用方按原来的方式打开。 */
  openLink(url: string): boolean;
  openSite(site: CompanySite): void;
}

export type SaveCompanySiteResult = "saved" | "duplicate" | "full" | "failed";

export interface CompanySiteDraft {
  name: string;
  url: string;
}
