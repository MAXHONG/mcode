import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  TID_BROWSER_ADDRESS_INPUT,
  TID_BROWSER_PERMISSION_ALLOW_ONCE,
  TID_COMPANY_SITES_SIGN_OUT,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@mcode/shared/test-ids";
import { openFirstBrowserTab } from "#e2e/helpers/browser-side-pane";
import {
  COMPANY_PAGE,
  COMPANY_PARTITION,
  GENERIC_PARTITION,
  openSavedCompanySite,
  readCompanySiteTabs,
  readPartitionCookies,
  runInContents,
  signInToDocument,
  startCompanySites,
  waitForCompanySiteTab,
  type CompanySiteFixture,
} from "#e2e/helpers/company-sites";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  pinE2ELocale,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";

const COMPANY_TEXTS = [COMPANY_PAGE.title, COMPANY_PAGE.body, COMPANY_PAGE.room];
const GENERIC_COOKIE = "generic_keep";
const RECENT_VISITS_KEY = "mcode-browser-recent-visits:";

describe("公司网址的登录和痕迹", () => {
  let site: CompanySiteFixture;
  let publicSite: { server: Server; origin: string };

  before(async () => {
    publicSite = await startPublicSite();
    site = await startCompanySites();
    await prepareConversationE2E({ skipProvider: true });
    await pinE2ELocale("zh-CN");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await site.close();
    await new Promise<void>((resolve) => publicSite.server.close(() => resolve()));
    await clearAppData();
  });

  it("弹窗登录把结果传回原页面，原页面不重新加载", async () => {
    await openSavedCompanySite("approval");
    const page = await waitForCompanySiteTab("/approval");
    await runInContents(page.guestId, "document.querySelector('#open-login').click(); null");

    let popup: PopupSnapshot | null = null;
    await browser.waitUntil(
      async () => {
        popup = await readPopup();
        return popup?.path === "/popup-login";
      },
      { timeout: 20000, timeoutMsg: "登录弹窗没有打开" },
    );
    // 弹窗和原页面在同一个分区里，并且没有 preload；标题只显示真实主机名。
    expect(popup).toEqual({
      path: "/popup-login",
      companyPartition: true,
      sandbox: true,
      preload: null,
      title: "127.0.0.1",
    });

    await browser.electron.execute((electron) => {
      const win = electron.BrowserWindow.getAllWindows().find((item) => item.getParentWindow());
      void win?.webContents
        .executeJavaScript("document.querySelector('#confirm').click()", true)
        // 点击会关掉这个窗口，返回值可能收不到。
        .catch(() => undefined);
    });
    await browser.waitUntil(async () => !(await readPopup()), {
      timeout: 20000,
      timeoutMsg: "确认登录后弹窗没有关闭",
    });
    expect(await runInContents(page.guestId, "document.querySelector('#user').textContent")).toBe(
      "张三",
    );
    expect(site.hits.get("/approval")).toBe(1);
  });

  it("后台标签页的小窗口请求权限时，先切到它所属的标签页再问", async () => {
    const [approval] = await readCompanySiteTabs();
    await openSavedCompanySite("doc");
    await waitForCompanySiteTab("/login");
    await runInContents(approval!.guestId, "document.querySelector('#open-login').click(); null");
    await browser.waitUntil(async () => (await readPopup())?.path === "/popup-login", {
      timeout: 20000,
      timeoutMsg: "登录弹窗没有打开",
    });
    const popupId = await readPopupContentsId();
    await requestNotification(popupId);
    await allowOnce();
    expect(await waitForCompanySiteTab("/approval")).toMatchObject({ tabId: approval!.tabId });
    await waitForNotificationAnswer(popupId, "granted");
    // 答完以后还是原来的小窗口，仍然跟着主窗口。
    expect(await readPopup()).toMatchObject({ path: "/popup-login" });
    await browser.electron.execute(
      (electron, id) =>
        electron.BrowserWindow.fromWebContents(electron.webContents.fromId(id)!)?.close(),
      popupId,
    );
  });

  it("重启后有效期内的登录还在，没有有效期的随退出失效", async () => {
    await openSavedCompanySite("doc");
    await signInToDocument();
    expect(await readPartitionCookies(COMPANY_PARTITION)).toEqual([
      COMPANY_PAGE.loginCookie,
      `${COMPANY_PAGE.sessionCookie}(会话)`,
    ]);
    expect(await readPartitionCookies(GENERIC_PARTITION)).toEqual([]);

    // ChromeDriver 会直接结束进程；正常退出时 Chromium 会自己把 Cookie 写到磁盘。
    await browser.electron.execute(
      (electron, partition) => electron.session.fromPartition(partition).cookies.flushStore(),
      COMPANY_PARTITION,
    );
    await reloadElectronSessionPreservingBrowserProfile(browser);
    await prepareConversationE2E({ skipProvider: true });
    expect(await readPartitionCookies(COMPANY_PARTITION)).toEqual([COMPANY_PAGE.loginCookie]);
    const logins = site.hits.get("/login");
    await openSavedCompanySite("doc");
    await waitForCompanySiteTab("/doc");
    expect(site.hits.get("/login")).toBe(logins);
  });

  it("最近访问、日志和本机数据里没有公司网址的地址和标题", async () => {
    // 对照：普通网页会进最近访问，说明下面查的位置是对的。
    await openFirstBrowserTab();
    const address = await $(`[data-testid="${TID_BROWSER_ADDRESS_INPUT}"]`);
    await address.setValue(`${publicSite.origin}/public`);
    await browser.keys("Enter");
    let visits = "";
    await browser.waitUntil(
      async () => {
        visits = await readRecentVisits();
        return visits.includes(`${publicSite.origin}/public`);
      },
      { timeout: 30000, timeoutMsg: "普通网页没有进入最近访问" },
    );
    expect(visits).not.toContain(site.origin);
    expect(await countVisitPreviews(site.origin)).toBe(0);

    // 系统浏览器打不开时，系统给的错误里带着完整网址。
    const failedUrl = `${site.origin}/detail`;
    const openExternal = await browser.electron.mock("shell", "openExternal");
    await openExternal.mockRejectedValue(new Error(`Failed to open: ${failedUrl} (0x483)`));
    await browser.execute(
      (url) =>
        (window as unknown as { zcode: { openExternal(url: string): void } }).zcode.openExternal(
          url,
        ),
      failedUrl,
    );

    await browser.electron.execute((electron) =>
      electron.session.defaultSession.flushStorageData(),
    );
    const userData = (await browser.electron.execute((electron) =>
      electron.app.getPath("userData"),
    )) as unknown as string;
    const { storageRoot } = getE2EAppDataPaths();
    const leaks = [
      ...(await findText(storageRoot, COMPANY_TEXTS)),
      ...(await findText(userData, COMPANY_TEXTS)),
    ];
    expect(leaks).toEqual([]);
    // 保存的网址本身写在设置里；日志里连网址的主机和端口都不应该有。
    const logs = (await browser.electron.execute(
      () => process.env.MCODE_E2E_RUNTIME_LOG_DIR,
    )) as unknown as string;
    expect((await findText(logs, ["company-sites"])).length).toBeGreaterThan(0);
    await browser.waitUntil(async () => (await findText(logs, ["[open-external]"])).length > 0, {
      timeout: 15000,
      timeoutMsg: "系统浏览器打不开时没有记日志",
    });
    expect(await findText(logs, [site.origin, ...COMPANY_TEXTS])).toEqual([]);
  });

  it("退出公司网址的登录不影响内置浏览器，清除全部两边都清", async () => {
    await setGenericCookie();
    // 已经确认过退出，页面里没保存的内容不能再拦一次。
    const leavePrompt = await browser.electron.mock("dialog", "showMessageBoxSync");
    await openSavedCompanySite("doc");
    const page = await waitForCompanySiteTab("/doc");
    await runInContents(
      page.guestId,
      "addEventListener('beforeunload', (event) => event.preventDefault()); null",
    );
    await requestNotification(page.guestId);
    await allowOnce();
    await waitForNotificationAnswer(page.guestId, "granted");
    await openBrowserSettings();
    await clickTestIdByDom(TID_COMPANY_SITES_SIGN_OUT);
    await confirmDialog("退出登录");
    await browser.waitUntil(
      async () => (await readPartitionCookies(COMPANY_PARTITION)).length === 0,
      { timeout: 20000, timeoutMsg: "退出登录后公司分区还有 Cookie" },
    );
    expect(await readPartitionCookies(GENERIC_PARTITION)).toEqual([GENERIC_COOKIE]);
    await expect(leavePrompt).not.toHaveBeenCalled();

    // 打开着的页面回到登录页，重新登录后再走“清除全部”。
    await openSavedCompanySiteFromSettings();
    await signInToDocument();
    // “仅本次允许”的答复跟着登录一起清掉。
    expect(await runInContents(page.guestId, "Notification.permission")).not.toBe("granted");
    expect(await readPartitionCookies(COMPANY_PARTITION)).toContain(COMPANY_PAGE.loginCookie);
    await openBrowserSettings();
    await clickButton("清除全部");
    await confirmDialog("确认清除");
    await browser.waitUntil(
      async () =>
        (await readPartitionCookies(COMPANY_PARTITION)).length === 0 &&
        (await readPartitionCookies(GENERIC_PARTITION)).length === 0,
      { timeout: 20000, timeoutMsg: "清除全部后仍有 Cookie" },
    );
  });
});

interface PopupSnapshot {
  path: string;
  companyPartition: boolean;
  sandbox: boolean;
  preload: string | null;
  title: string;
}

function readPopup(): Promise<PopupSnapshot | null> {
  return browser.electron.execute((electron, partition) => {
    const win = electron.BrowserWindow.getAllWindows().find((item) => item.getParentWindow());
    if (!win) return null;
    const url = win.webContents.getURL();
    const { preload, sandbox } = (
      win.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
    ).getLastWebPreferences();
    return {
      path: url.startsWith("https:") ? new URL(url).pathname : "",
      companyPartition: win.webContents.session === electron.session.fromPartition(partition),
      sandbox: sandbox === true,
      preload: preload ?? null,
      title: win.getTitle(),
    };
  }, COMPANY_PARTITION) as unknown as Promise<PopupSnapshot | null>;
}

function readPopupContentsId(): Promise<number> {
  return browser.electron.execute(
    (electron) =>
      electron.BrowserWindow.getAllWindows().find((item) => item.getParentWindow())?.webContents
        .id ?? 0,
  ) as unknown as Promise<number>;
}

function requestNotification(webContentsId: number): Promise<null> {
  return runInContents(
    webContentsId,
    "void Notification.requestPermission().then((answer) => { window.__answer = answer; }); null",
  );
}

async function allowOnce(): Promise<void> {
  const button = await $(`[data-testid="${TID_BROWSER_PERMISSION_ALLOW_ONCE}"]`);
  await button.waitForDisplayed({ timeout: 15000, timeoutMsg: "没有出现权限询问" });
  await button.click();
}

async function waitForNotificationAnswer(webContentsId: number, answer: string): Promise<void> {
  await browser.waitUntil(
    async () => (await runInContents(webContentsId, "window.__answer")) === answer,
    { timeout: 15000, timeoutMsg: `权限请求的结果不是 ${answer}` },
  );
}

function setGenericCookie(): Promise<void> {
  return browser.electron.execute(
    (electron, partition, name) =>
      electron.session.fromPartition(partition).cookies.set({
        url: "https://keep.example/",
        name,
        value: "1",
        expirationDate: Date.now() / 1000 + 3600,
      }),
    GENERIC_PARTITION,
    GENERIC_COOKIE,
  ) as unknown as Promise<void>;
}

async function openBrowserSettings(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "browser"));
}

async function openSavedCompanySiteFromSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
  await openSavedCompanySite("doc");
}

async function clickButton(label: string, scope = "body"): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (text, selector) => {
          const button = Array.from(
            document.querySelectorAll<HTMLButtonElement>(`${selector} button`),
          ).find((item) => item.textContent?.trim() === text && !item.disabled);
          button?.click();
          return Boolean(button);
        },
        label,
        scope,
      ),
    { timeout: 15000, timeoutMsg: `没有找到按钮：${label}` },
  );
}

function confirmDialog(label: string): Promise<void> {
  return clickButton(label, ':is([role="alertdialog"], [role="dialog"])');
}

function readRecentVisits(): Promise<string> {
  return browser.execute(
    (prefix) =>
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => window.localStorage.getItem(key) ?? "")
        .join("\n"),
    RECENT_VISITS_KEY,
  );
}

/** 最近访问的缩略图单独存在 IndexedDB 里。 */
function countVisitPreviews(origin: string): Promise<number> {
  return browser.execute(async (needle) => {
    const request = window.indexedDB.open("mcode-browser-visit-previews");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      if (!database.objectStoreNames.contains("previews")) return 0;
      const all = database.transaction("previews").objectStore("previews").getAll();
      const items = await new Promise<unknown[]>((resolve, reject) => {
        all.onsuccess = () => resolve(all.result as unknown[]);
        all.onerror = () => reject(all.error);
      });
      return items.filter((item) => JSON.stringify(item).includes(needle)).length;
    } finally {
      database.close();
    }
  }, origin) as unknown as Promise<number>;
}

/** 找出带有这些文字的文件。公司网址自己的分区和官方插件缓存不在检查范围。 */
async function findText(root: string, needles: string[]): Promise<string[]> {
  const patterns = needles.flatMap((text) => [
    Buffer.from(text, "utf8"),
    Buffer.from(text, "utf16le"),
  ]);
  const found: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (/[\\/](?:mcode-company-sites|plugins[\\/]cache)$/.test(path)) continue;
        await visit(path);
      } else if (entry.isFile() && (await stat(path)).size < 32 * 1024 * 1024) {
        const content = await readFile(path);
        if (patterns.some((pattern) => content.includes(pattern))) found.push(relative(root, path));
      }
    }
  };
  await visit(root);
  return found;
}

async function startPublicSite(): Promise<{ server: Server; origin: string }> {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end("<!doctype html><title>公开网页</title><h1>公开网页</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
