import type { CompanySite, CompanySiteHostRules } from "./contract.js";

const DOCUMENT_HOSTS = ["alidocs.dingtalk.com", "docs.dingtalk.com"];

const BUILT_IN_HOSTS = [...DOCUMENT_HOSTS, "deap-agent.dingtalk.com", "deap.dingtalk.com"];

/** 企业各有自己的子域名，所以这几个按上级域名识别。 */
const BUILT_IN_PARENT_DOMAINS = ["feishu.cn", "larksuite.com", "larkoffice.com"];

/**
 * 这些域名下的官方主机：登录、授权、开放平台、应用目录和官网，不属于某家企业。
 * 登录和授权由连接账号的流程打开，不能因为域名相同就当成公司网址。
 */
const OFFICIAL_HOST_LABELS = new Set([
  "accounts",
  "app",
  "applink",
  "login",
  "open",
  "passport",
  "www",
]);

/** 登录页（如 login.dingtalk.com）不是公司网址，但导入它的登录后，AI 就能自动登录进文档。 */
const IMPORT_SKIPPED_DOMAINS = ["dingtalk.com", ...BUILT_IN_PARENT_DOMAINS];

function parseHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function isUnder(hostname: string, parentDomain: string): boolean {
  return hostname.endsWith(`.${parentDomain}`);
}

/** 企业自己的子域名：在上级域名之下，并且不是官方主机。 */
function isTenantHost(hostname: string, parentDomain: string): boolean {
  if (!isUnder(hostname, parentDomain)) return false;
  const label = hostname
    .slice(0, -parentDomain.length - 1)
    .split(".")
    .at(-1)!;
  return !OFFICIAL_HOST_LABELS.has(label);
}

export function createCompanySiteHostRules(
  savedSites: readonly Pick<CompanySite, "url">[],
): CompanySiteHostRules {
  const hosts = new Set(BUILT_IN_HOSTS);
  for (const site of savedSites) {
    const hostname = parseHttpsUrl(site.url)?.hostname;
    if (hostname) hosts.add(hostname);
  }
  const matchesHost = (hostname: string) =>
    hosts.has(hostname) || BUILT_IN_PARENT_DOMAINS.some((parent) => isTenantHost(hostname, parent));
  return {
    matchesHost,
    skipsImport(value) {
      const shared = value.startsWith(".");
      const domain = (shared ? value.slice(1) : value).toLowerCase();
      return (
        matchesHost(domain) ||
        IMPORT_SKIPPED_DOMAINS.some((parent) => domain === parent || isUnder(domain, parent)) ||
        (shared && [...hosts].some((host) => isUnder(host, domain)))
      );
    },
  };
}

/** 只认 https，不认带用户名或密码的网址；端口不参与比较。 */
export function isCompanySiteUrl(
  value: string,
  savedSites: readonly Pick<CompanySite, "url">[],
): boolean {
  const url = parseHttpsUrl(value);
  if (!url || url.username || url.password) return false;
  return createCompanySiteHostRules(savedSites).matchesHost(url.hostname);
}

/** 钉钉、飞书放文档的网站，文档助手能用官方接口读；智能体页面和公司自己的系统不算。 */
export function isDocumentPlatformUrl(value: string): boolean {
  const hostname = parseHttpsUrl(value)?.hostname;
  if (!hostname) return false;
  return (
    DOCUMENT_HOSTS.includes(hostname) ||
    BUILT_IN_PARENT_DOMAINS.some((parent) => isTenantHost(hostname, parent))
  );
}

/** 这些网址的路径里已经有文档编号，参数和锚点只影响打开后停在哪里。 */
function hasDocumentIdInPath(url: URL): boolean {
  if (DOCUMENT_HOSTS.includes(url.hostname)) return url.pathname.startsWith("/i/");
  return BUILT_IN_PARENT_DOMAINS.some((parent) => isUnder(url.hostname, parent));
}

function identifyingParams(url: URL): Map<string, string> {
  return new Map([...url.searchParams].filter(([name]) => !name.startsWith("utm_")));
}

/** 钉钉文档的两个域名里，同一个编号打开的是同一份。 */
function isSameSite(a: URL, b: URL): boolean {
  if (a.origin === b.origin) return a.origin !== "null";
  return [a, b].every(
    ({ origin, hostname, pathname }) =>
      origin === `https://${hostname}` &&
      DOCUMENT_HOSTS.includes(hostname) &&
      pathname.startsWith("/i/nodes/"),
  );
}

/** 公司系统常用锚点换页（如 `/#/detail/2`），这种锚点是地址的一部分；其他锚点只是标题定位。 */
function hashRoute(url: URL): string {
  return /^#!?\//.test(url.hash) ? url.hash : "";
}

/**
 * 是不是同一个文档；同一个文档只开一个标签页。网站和路径要一样。
 * 有的网址靠参数或锚点区分文档（如 `/document/edit?dentryKey=…`、`/#/detail/2`），对不上就算两个：
 * 多开一个标签页，好过切到别的文档。页面自己多加的参数不影响。
 */
export function isSameCompanySiteDocument(left: string, right: string): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(left);
    b = new URL(right);
  } catch {
    return false;
  }
  if (!isSameSite(a, b) || a.pathname !== b.pathname) return false;
  if (hasDocumentIdInPath(a)) return true;
  if (hashRoute(a) !== hashRoute(b)) return false;
  const [fewer, more] = [identifyingParams(a), identifyingParams(b)].sort(
    (first, second) => first.size - second.size,
  );
  return [...fewer!].every(([name, value]) => more!.get(name) === value);
}
