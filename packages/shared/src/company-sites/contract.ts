/**
 * company-sites-shared 对外契约：公司网址标签页在界面、服务和 main 之间共用的名称、结构和上限。
 * 规则见 docs/browser-use/2026-12-23-company-sites-spec.md。
 */

/** 用户保存的公司网址，写在应用设置 companySites。网址可能是内网地址，不进日志、遥测和手机远控。 */
export interface CompanySite {
  id: string;
  name: string;
  /** 只会是 https，不含用户名和密码。 */
  url: string;
}

/** 右侧面板标签页和打开网址请求上的标记。main 不信这个标记，只按页面实际所在的分区判断。 */
export const COMPANY_SITE_PROFILE = "company-site";
export type CompanySiteProfile = typeof COMPANY_SITE_PROFILE;

/** 公司网址单独的登录分区，与通用内置浏览器互不相通。webview 的 partition 属性必须用这个值。 */
export const COMPANY_SITES_PARTITION = "persist:mcode-company-sites";

export const MAX_SAVED_COMPANY_SITES = 30;
export const MAX_COMPANY_SITE_NAME_LENGTH = 60;
export const MAX_COMPANY_SITE_URL_LENGTH = 2048;

/** 最多同时打开的公司网址标签页。由界面判断，到了上限提示用户先关闭，不自动关。 */
export const MAX_OPEN_COMPANY_SITE_TABS = 8;

/** 按主机名判断是不是公司网址；内置名单和用户保存的网址一起生效。 */
export interface CompanySiteHostRules {
  /** 主机名完全相同，或在明确写出的上级域名之下。 */
  matchesHost(hostname: string): boolean;
  /**
   * 从 Chrome 导入时要不要跳过这个域，参数是主机名或 Cookie 的域。比识别链接更宽：
   * 钉钉、飞书的整个域名（包括登录页）和会发给公司网址的共享 Cookie 都跳过。
   * 用户保存的网址如果用另一个主机名做统一登录，这里认不出来。
   */
  skipsImport(domain: string): boolean;
}

/**
 * 公司网址的小窗口（如弹窗登录）请求权限时，main 在 EmbeddedBrowserPermissionPrompt 事件上加这个标记，
 * 并先把主窗口切到小窗口前面。界面用 isCompanySitePopupPrompt 判断，然后：
 * - 激活 guestWebContentsId 所属的公司网址标签页（面板收起时要展开）；
 * - 自己把事件放进询问队列：标签页不在前台时，没有组件在接收这个事件。
 * 后台标签页自己的请求没有这个标记，不能因此抢走用户正在看的标签页。
 */
export interface CompanySitePopupPrompt {
  fromCompanySitePopup: true;
}
