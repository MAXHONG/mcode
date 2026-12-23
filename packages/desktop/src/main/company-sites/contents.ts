import { session, type Session, type WebContents } from "electron";
import { COMPANY_SITES_PARTITION } from "@mcode/shared";

export function companySitesSession(): Session {
  return session.fromPartition(COMPANY_SITES_PARTITION);
}

/** 只看页面实际所在的分区。界面传来的 profile 标记和网址都不能作为依据。 */
export function isCompanySiteContents(contents: { readonly session?: unknown }): boolean {
  return contents.session === companySitesSession();
}

/** 写日志用的网址；公司网址页面只记动作和 id，不记地址。 */
export function loggableContentsUrl(
  contents: Pick<WebContents, "session" | "getURL">,
): string | undefined {
  return isCompanySiteContents(contents) ? undefined : contents.getURL();
}
