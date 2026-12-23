import type { FeishuDriverOptions } from "./contract.js";

/** 飞书和 Lark 是两套互不相通的服务；账号属于哪一套，由创建应用时平台返回的租户决定。 */
export type FeishuBrand = "feishu" | "lark";

export interface FeishuOrigins {
  /** 登录、授权和令牌。 */
  accounts: string;
  /** 业务接口和开放平台页面。 */
  open: string;
}

const ORIGINS: Record<FeishuBrand, FeishuOrigins> = {
  feishu: { accounts: "https://accounts.feishu.cn", open: "https://open.feishu.cn" },
  lark: { accounts: "https://accounts.larksuite.com", open: "https://open.larksuite.com" },
};

export function originsOf(brand: FeishuBrand, options: FeishuDriverOptions): FeishuOrigins {
  return {
    accounts: options.accountsOrigin ?? ORIGINS[brand].accounts,
    open: options.openOrigin ?? ORIGINS[brand].open,
  };
}

/** 登录页面只会出现在这些域名上；测试替换了地址时，以替换后的为准。 */
export function loginHostsOf(options: FeishuDriverOptions): string[] {
  const brands: readonly FeishuBrand[] = ["feishu", "lark"];
  const origins = brands.flatMap((brand) => Object.values(originsOf(brand, options)));
  return [...new Set(origins.map((origin: string) => new URL(origin).hostname))];
}

const APP_LINKS: Record<FeishuBrand, string> = {
  feishu: "https://applink.feishu.cn",
  lark: "https://applink.larksuite.com",
};

/** 在客户端里打开这个会话；电脑上会先经过网页。 */
export function chatLink(brand: FeishuBrand, chatId: string): string {
  return `${APP_LINKS[brand]}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`;
}

/** 文档链接所在的域名；企业有自己的子域名。 */
const DOCUMENT_HOST = /(?:^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/u;

export function isDocumentHost(hostname: string): boolean {
  return DOCUMENT_HOST.test(hostname);
}
