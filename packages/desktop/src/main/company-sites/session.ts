import { webContents, type WebContents } from "electron";
import type { EmbeddedBrowserDataClearResult } from "@mcode/shared";
import { applyEmbeddedBrowserPermissionPolicy } from "@desktop/main/embeddedBrowserPermissionPolicy.js";
import { createEmbeddedBrowserSitePermissionStore } from "@desktop/main/embeddedBrowserSitePermissionStore.js";
import { createEmbeddedBrowserSitePermissions } from "@desktop/main/embeddedBrowserSitePermissions.js";
import { companySitesSession, isCompanySiteContents } from "./contents.js";
import type { CompanySiteLogger, CompanySitesSessionOptions } from "./contract.js";
import { keepUrlsOutOfLoadWarnings } from "./loadWarnings.js";
import { isWebUrl } from "./navigation.js";
import { closeCompanySitePopups, isCompanySiteSignIn, promptOnOwnerTab } from "./popups.js";
import { withoutOrigin } from "./privateLogger.js";

/** 官方登录页旁边写着现在是哪个网站，全屏会把它盖住；登录也用不到锁住鼠标和键盘。 */
const FORBIDDEN_WHILE_SIGNING_IN: ReadonlySet<string> = new Set([
  "fullscreen",
  "pointerLock",
  "keyboardLock",
]);

/** 权限规则装好以后才有值。 */
let clearPermissionAnswers: (() => Promise<void>) | undefined;

/** 没有权限规则时不能打开公司网址：分区会自动批准网页的所有请求。 */
export function isCompanySitesSessionReady(): boolean {
  return clearPermissionAnswers !== undefined;
}

/** 必须在任何窗口创建之前装好。 */
export async function installCompanySitesSession(
  options: CompanySitesSessionOptions,
): Promise<void> {
  keepUrlsOutOfLoadWarnings();
  const target = companySitesSession();
  target.protocol.handle("file", () => Response.error());
  const logger = {
    info: withoutOrigin(options.logger.info),
    warn: withoutOrigin(options.logger.warn),
  };
  const sitePermissions = await createEmbeddedBrowserSitePermissions({
    store: createEmbeddedBrowserSitePermissionStore(options.permissionFilePath),
    logger,
  });
  const policy = await applyEmbeddedBrowserPermissionPolicy(target, {
    logger,
    sitePermissions,
    isForbidden: (contents, permission) =>
      FORBIDDEN_WHILE_SIGNING_IN.has(permission) && isCompanySiteSignIn(contents),
    prompt: (request, contents) =>
      promptOnOwnerTab(request, contents, options.permissionUi.promptPermission),
    devicePicker: options.permissionUi.devicePicker,
    onDisplayMediaRequest: options.permissionUi.onDisplayMediaRequest,
  });
  clearPermissionAnswers = async () => {
    policy.clearSessionAnswers();
    await sitePermissions.clear();
  };
}

/** 换掉页面时不听页面的离开提示：用户已经选择退出登录。 */
async function replacePage(contents: WebContents, url: string): Promise<void> {
  if (contents.isDestroyed()) return;
  const leave = (event: { preventDefault(): void }) => event.preventDefault();
  contents.prependListener("will-prevent-unload", leave);
  try {
    await contents.loadURL(url);
  } catch {
    // 打不开时页面自己显示错误，不影响清除结果。
  } finally {
    if (!contents.isDestroyed()) contents.off("will-prevent-unload", leave);
  }
}

/**
 * 退出公司网址的登录。先让打开的页面离开，否则它们会在清除时把登录信息写回来；
 * 清完再打开原来的网址，用户看到的就是登录页。
 */
export async function clearCompanySites(
  logger: CompanySiteLogger,
): Promise<EmbeddedBrowserDataClearResult> {
  const target = companySitesSession();
  closeCompanySitePopups();
  const pages = webContents
    .getAllWebContents()
    .filter(
      (contents) =>
        contents.getType() === "webview" &&
        isCompanySiteContents(contents) &&
        isWebUrl(contents.getURL()),
    )
    .map((contents) => ({ contents, url: contents.getURL() }));
  await Promise.all(pages.map(({ contents }) => replacePage(contents, "about:blank")));
  let success = true;
  try {
    await target.clearCache();
    await target.clearStorageData();
    await target.clearAuthCache();
    await clearPermissionAnswers?.();
    logger.info("[company-sites] data cleared", { openPages: pages.length });
  } catch {
    success = false;
    logger.warn("[company-sites] failed to clear data");
  }
  for (const { contents, url } of pages) void replacePage(contents, url);
  return success ? { success } : { success, error: "company_sites_clear_failed" };
}
