import type { CompanySiteOpenRequest } from "./contract.js";

const OPEN_COMPANY_SITE_EVENT = "mcode:open-company-site";

/** 从设置页打开公司网址。设置层盖在工作区上面，调用方还要自己关闭设置页。 */
export function requestCompanySitePane(request: CompanySiteOpenRequest): void {
  window.dispatchEvent(
    new CustomEvent<CompanySiteOpenRequest>(OPEN_COMPANY_SITE_EVENT, { detail: request }),
  );
}

export function addCompanySitePaneListener(
  listener: (request: CompanySiteOpenRequest) => void,
): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<CompanySiteOpenRequest>).detail);
  window.addEventListener(OPEN_COMPANY_SITE_EVENT, handle);
  return () => window.removeEventListener(OPEN_COMPANY_SITE_EVENT, handle);
}
