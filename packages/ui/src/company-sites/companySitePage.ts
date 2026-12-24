import { isCompanySiteUrl, type CompanySite } from "@mcode/shared";

const SIGN_IN_HOST = /^(?:accounts?|auth|login|oauth2?|passport|signin|sso)\./i;
const SIGN_IN_PATH = /\/(?:login|oauth2?|passport|signin|sso)(?:[/.]|$)/i;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** 登录页不算文档本身：记它的网址会让“同一个文档”认错，也只有登录框会因为面板太窄被切掉。 */
export function isSignInPage(
  value: string,
  {
    openedUrl,
    landed,
    savedSites,
  }: {
    openedUrl: string;
    /** 已经在正式页面停下过。 */
    landed: boolean;
    savedSites: readonly CompanySite[];
  },
): boolean {
  const url = parseUrl(value);
  if (!url) return false;
  if (SIGN_IN_PATH.test(url.pathname)) return true;
  // 用户自己保存的网址，主机名叫 sso、auth 也是要用的页面。
  const isSavedHost = savedSites.some((site) => parseUrl(site.url)?.hostname === url.hostname);
  if (SIGN_IN_HOST.test(url.hostname) && !isSavedHost) return true;
  // 公司系统可能从 https 跳到自己的 http 页面，不算换了域名。
  const isCompanyHost = (page: string) =>
    isCompanySiteUrl(page.replace(/^http:/i, "https:"), savedSites);
  // 刚打开就跳到别的域名，多半是公司自己的统一登录；看过正式页面以后再去，就是用户离开了。
  return !landed && isCompanyHost(openedUrl) && !isCompanyHost(value);
}

/** 来源和路径都一样，参数不看。 */
export function isSameAddress(left: string, right: string): boolean {
  const [a, b] = [parseUrl(left), parseUrl(right)];
  return a !== null && b !== null && a.origin === b.origin && a.pathname === b.pathname;
}

/** 地址栏里显示的网址。主机名和路径分开，好让主机名优先显示。 */
export function describeCompanySiteUrl(value: string): {
  /** 不是 https，内容可能被别人看到或改掉。 */
  insecure: boolean;
  host: string;
  path: string;
} {
  const url = parseUrl(value);
  if (!url) return { insecure: false, host: value, path: "" };
  return {
    insecure: url.protocol !== "https:",
    host: url.host,
    path: url.pathname === "/" ? "" : readablePath(url.pathname),
  };
}

export function displayCompanySiteUrl(value: string): string {
  const { host, path } = describeCompanySiteUrl(value);
  return `${host}${path}`;
}

function readablePath(pathname: string): string {
  try {
    // 控制字符和空白保持编码：双向控制字符会改变显示顺序，让人看错网址。
    return decodeURI(pathname).replace(/[\p{Cc}\p{Cf}\p{Z}]/gu, encodeURIComponent);
  } catch {
    return pathname;
  }
}
