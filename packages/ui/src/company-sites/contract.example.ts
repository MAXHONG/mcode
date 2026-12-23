import type { CompanySiteLinks } from "./contract.js";

/** 示例：用户点了一个链接，公司网址交给入口，其他链接照旧。 */
export function openClickedLink(
  links: CompanySiteLinks | null,
  url: string,
  openExternal: (url: string) => void,
): void {
  if (links?.openLink(url)) return;
  openExternal(url);
}
