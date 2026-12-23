import { z } from "zod";
import {
  MAX_COMPANY_SITE_NAME_LENGTH,
  MAX_COMPANY_SITE_URL_LENGTH,
  MAX_SAVED_COMPANY_SITES,
  type CompanySite,
} from "./contract.js";

/** 不带点的中文是名称（如“销售系统”），不是主机名；oa 这类英文内网短名照常可用。 */
function isPlainName(hostname: string): boolean {
  return hostname.startsWith("xn--") && !hostname.includes(".");
}

/** 整理用户输入的网址：没写协议时按 https，去掉用户名和密码；不是 https 或不成网址时返回 null。 */
export function normalizeCompanySiteUrl(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > MAX_COMPANY_SITE_URL_LENGTH) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" || !url.hostname || isPlainName(url.hostname)) return null;
    url.username = "";
    url.password = "";
    return url.href.length > MAX_COMPANY_SITE_URL_LENGTH ? null : url.href;
  } catch {
    return null;
  }
}

const companySiteSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(MAX_COMPANY_SITE_NAME_LENGTH),
  url: z.string().transform((value, context) => {
    const url = normalizeCompanySiteUrl(value);
    if (url) return url;
    context.addIssue({ code: "custom", message: "company site url must be https" });
    return z.NEVER;
  }),
});

function hasUniqueIds(sites: readonly CompanySite[]): boolean {
  return new Set(sites.map((site) => site.id)).size === sites.length;
}

/** 写入设置时用：有一条不合格就整体拒绝。 */
export const companySitesPatchSchema = z
  .array(companySiteSchema)
  .max(MAX_SAVED_COMPANY_SITES)
  .refine(hasUniqueIds, "company site ids must be unique");

/** 读取设置文件时用：旧设置没有这一项；丢掉坏条目，不能让整份设置退回默认值。 */
export const companySitesSettingSchema = z
  .array(z.unknown())
  .catch([])
  .transform((items) => {
    const sites = new Map<string, CompanySite>();
    for (const item of items) {
      const site = companySiteSchema.safeParse(item);
      if (site.success && !sites.has(site.data.id)) sites.set(site.data.id, site.data);
      if (sites.size === MAX_SAVED_COMPANY_SITES) break;
    }
    return [...sites.values()];
  });

/** 设置离开本机界面之前（日志、反馈打包、手机远控）去掉公司网址。 */
export function omitCompanySites<T extends { companySites?: unknown }>(
  settings: T,
): Omit<T, "companySites"> {
  const { companySites: _companySites, ...rest } = settings;
  return rest;
}
