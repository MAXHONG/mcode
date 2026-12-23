import { MAX_OPEN_COMPANY_SITE_TABS, type CompanySite } from "./contract.js";
import { isCompanySiteUrl, isSameCompanySiteDocument } from "./hostRules.js";

export type CompanySiteOpenDecision =
  | { kind: "not-company-site" }
  | { kind: "focus"; tabId: string }
  | { kind: "limit" }
  | { kind: "open" };

/** 示例：点了一个链接，先认网址，再找同一个文档，最后看上限。 */
export function decideCompanySiteOpen(
  url: string,
  savedSites: readonly CompanySite[],
  openTabs: readonly { id: string; url: string }[],
): CompanySiteOpenDecision {
  if (!isCompanySiteUrl(url, savedSites)) return { kind: "not-company-site" };
  const existing = openTabs.find((tab) => isSameCompanySiteDocument(tab.url, url));
  if (existing) return { kind: "focus", tabId: existing.id };
  return openTabs.length >= MAX_OPEN_COMPANY_SITE_TABS ? { kind: "limit" } : { kind: "open" };
}
