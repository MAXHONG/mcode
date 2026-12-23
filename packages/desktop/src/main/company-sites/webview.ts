import type { BrowserWindow, WebContents, WebPreferences } from "electron";
import { COMPANY_SITES_PARTITION, type Locale } from "@mcode/shared";
import type { CompanySiteLogger, CompanySiteWebviewDecision } from "./contract.js";
import { installLeavePrompt } from "./leavePrompt.js";
import { dropBlankHistory, isBlankPage, protocolOf } from "./navigation.js";
import { installCompanySiteContents } from "./popups.js";
import { isCompanySitesSessionReady } from "./session.js";

/** 分区名大小写不同时，用的是磁盘上同一份登录，但不是同一个 Session，后面的判断会认不出来。 */
function isCompanySitesPartition(partition: string | undefined): boolean {
  return partition?.toLowerCase() === COMPANY_SITES_PARTITION;
}

/**
 * 创建 webview 前的硬化。没有 preload：设计模式、元素选取和对话框桥都不进公司页面，
 * 网页的 alert/confirm 用系统自带的对话框。
 */
export function configureCompanySiteWebview(
  webPreferences: WebPreferences,
  params: Record<string, string>,
): CompanySiteWebviewDecision {
  if (
    !isCompanySitesPartition(webPreferences.partition) &&
    !isCompanySitesPartition(params.partition)
  ) {
    return "not-company-site";
  }
  if (!isCompanySitesSessionReady()) return "blocked";
  const src = params.src ?? "";
  if (!isBlankPage(src) && protocolOf(src) !== "https:") return "blocked";
  delete webPreferences.preload;
  delete params.preload;
  delete params.nodeintegration;
  delete params.nodeintegrationinsubframes;
  delete params.disablewebsecurity;
  delete webPreferences.enableBlinkFeatures;
  delete webPreferences.additionalArguments;
  webPreferences.partition = COMPANY_SITES_PARTITION;
  webPreferences.sandbox = true;
  webPreferences.contextIsolation = true;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.webviewTag = false;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.experimentalFeatures = false;
  // 弹窗由 setWindowOpenHandler 逐个判断；这里不放开的话登录窗口根本打不开。
  // 此时 allowpopups 属性已经换算成 disablePopups，改 params 不起作用。
  (webPreferences as WebPreferences & { disablePopups?: boolean }).disablePopups = false;
  return "ready";
}

export function attachCompanySiteGuest({
  guest,
  host,
  getLocale,
  logger,
}: {
  guest: WebContents;
  host: BrowserWindow;
  getLocale: () => Locale;
  logger: Pick<CompanySiteLogger, "warn">;
}): void {
  dropBlankHistory(guest);
  installLeavePrompt(guest, host, getLocale);
  installCompanySiteContents(guest, { guest, host, getLocale }, logger);
}
