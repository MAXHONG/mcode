import type { ReactNode } from "react";
import type { COMPANY_SITE_PROFILE, CompanySite } from "@mcode/shared";

/**
 * company-sites-ui 对外契约：公司网址的打开入口、右侧面板标签页、设置，以及连接账号时的官方登录页。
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

/** 标签页里的网页现在停在哪里，给旁边的文档助手用。只在内存里，标签页关掉就没有了。 */
export interface CompanySitePage {
  /** 登录页、还没有打开好时为 null。 */
  url: string | null;
  /** 用户要看的那一页：停在登录页、还没有打开好时，是登录以后会回到的那一页；其他时候就是 url。 */
  wantedUrl: string;
  /** 停在登录页：要在网页里登录以后才看得到。 */
  signingIn: boolean;
  /** 这一页是什么时候打开的，刷新或换到另一篇时更新；还没有打开时为 null。 */
  loadedAt: number | null;
  /** 沿用网页自己的“留下 / 离开”询问。停在登录页时重新打开要看的那一页，在别处登录好了就能直接看到。 */
  reload(): void;
}

/** 从标签页进文档助手的工作台：read 是“AI 阅读”，会话开着；edit 是“放大编辑”，会话先收起。 */
export type CompanySiteWorkbenchEntry = "read" | "edit";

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

/** 连接账号时，登录窗口里的官方登录页。和公司网址是同一份登录，AI 看不到。 */
export interface OfficialSignInPageProps {
  /** 这一步的官方链接；调用方先核对过域名。换了链接就从头打开。 */
  url: string;
  /** 某个地址是不是在官方登录和授权的范围里；停在范围外时写明是哪个网站。 */
  isOfficialUrl: (url: string) => boolean;
  /** 浏览器授权最后跳回的本机地址；到了这里不显示主机名和“不安全”。扫码那一步没有。 */
  callbackUrl?: string;
  /** 顶上那一行右边放的按钮。 */
  actions: ReactNode;
}
