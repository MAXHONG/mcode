import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { TID_COMPANY_SITE_VIEW, TID_TASK_ITEM, testId } from "@mcode/shared/test-ids";
import { readCompanySiteTabs } from "#e2e/helpers/company-sites";
import { clearAppData, seedSettings } from "#e2e/helpers/desktop-app";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";

const MARKER = "E2E_COMPANY_SITE_PHONE";
const DONE_MARKER = `${MARKER}_DONE`;
const DOCUMENT_URL = "https://alidocs.dingtalk.com/i/nodes/e2eXingheWeekly?from=chat";
const artifactDir = resolve(
  process.env.MCODE_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/company-site-phone",
);

describe("手机远控里打开公司网址", () => {
  before(async function () {
    this.timeout(120000);
    await seedSettings({ locale: "zh-CN", localePreference: "zh-CN" });
    await skipOccupationOnboardingIfPresent();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("在手机浏览器里打开，电脑的面板和系统浏览器都不动", async function () {
    this.timeout(300000);
    const openExternal = await browser.electron.mock("shell", "openExternal");
    await sendV4Prompt(`${MARKER}: 给我销售周报的原文链接。`);
    await waitForV4AssistantMessageContaining(DONE_MARKER, 60000);
    const { sessionId } = await waitForV4Pane(
      (pane) => !pane.canStop && Boolean(pane.sessionId && pane.sessionId !== "draft"),
      "电脑上的对话没有结束",
      60000,
    );

    const endpoint = process.env.MCODE_WEB_REMOTE_CONTROL_URL;
    if (!endpoint) throw new Error("缺少手机远控 fixture");
    const pairingUrl = await obtainUnreadPairingUrl(new URL(endpoint).origin);
    const executablePath = process.env.MCODE_E2E_MOBILE_BROWSER_EXECUTABLE;
    const chrome = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      headless: true,
    });
    try {
      const phone = await chrome.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      await seedMobileFixtureLogin(phone);
      // 真实的钉钉网址由假页面代答，测试不访问外网。
      const requested: string[] = [];
      await phone.route("https://alidocs.dingtalk.com/**", (route) => {
        requested.push(route.request().url());
        return route.fulfill({ contentType: "text/html", body: "<title>phone</title>" });
      });
      const page = await phone.newPage();
      await openMobilePairingPage(page, pairingUrl, {
        artifactDir,
        caseMarker: MARKER,
        phase: "pairing",
        readySelector: '[data-testid="sidebar"], [data-mobile-page="chat"]',
      });
      await showMobileTaskHome(page);
      for (const toggle of await page.getByTestId("virtual-project-toggle").all()) {
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.tap();
      }
      await page.getByTestId(testId(TID_TASK_ITEM, sessionId!)).first().tap();
      await page.locator(`[data-session-id="${sessionId}"]`).waitFor({ timeout: 60000 });

      const popup = phone.waitForEvent("page", { timeout: 15000 });
      await page.getByText("星河科技销售周报").last().tap();
      const opened = await popup;
      await opened.waitForLoadState();
      await page.screenshot({ path: resolve(artifactDir, "company-site-phone.png") });
      expect(opened.url()).toBe(DOCUMENT_URL);
      expect(requested).toEqual([DOCUMENT_URL]);
      expect(await opened.evaluate(() => window.opener === null)).toBe(true);
      expect(await page.getByTestId(TID_COMPANY_SITE_VIEW).count()).toBe(0);
    } finally {
      await chrome.close();
    }

    expect(await readCompanySiteTabs()).toEqual([]);
    await expect(openExternal).not.toHaveBeenCalled();
  });
});
