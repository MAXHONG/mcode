import { TID_TASK_NEW_BUTTON } from "@mcode/shared/test-ids";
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
  type CompanySiteTabSnapshot,
} from "#e2e/helpers/company-sites";
import {
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

const PROMPT_MARKER = "E2E_COMPANY_SITE_ISOLATION";
const FINAL_MARKER = "E2E_COMPANY_SITE_ISOLATION_DONE";
const PROBE_TOOL_CALL_ID = "toolu_e2e_company_site_probe";
const PROBE_MARKER = "E2E_COMPANY_SITE_PROBE_DONE";
/** 登录后的页面才有的内容，AI 发给模型的任何请求里都不能出现。 */
const PRIVATE_TEXTS = [
  COMPANY_PAGE.title,
  COMPANY_PAGE.body,
  COMPANY_PAGE.room,
  `${COMPANY_PAGE.loginCookie}=`,
];

interface ProbeAttempt {
  name: string;
  ok: boolean;
  detail: string | null;
}

describe("AI 看不到公司网址页面", () => {
  let site: CompanySiteFixture;
  let page: CompanySiteTabSnapshot;
  let attempts: ProbeAttempt[] = [];

  before(async () => {
    site = await startCompanySites();
    await prepareV4ConversationE2E();
    await openSavedCompanySite("doc");
    page = await signInToDocument();
    await runInContents(page.guestId, "document.querySelector('#editor').value='没重载'; null");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await site.close();
    await clearAppData();
  });

  it("界面就算把页面当成内置浏览器登记，也会被拒绝", async () => {
    // main 按页面实际所在的分区判断，不看界面传来的 key 和归属。
    const result = await browser.execute(
      (guestId) =>
        (
          window as unknown as {
            zcode: { browserViewAttachGuest(payload: object): Promise<unknown> };
          }
        ).zcode.browserViewAttachGuest({
          key: `browser:${guestId}`,
          webContentsId: guestId,
          active: true,
          sessionId: "unscoped",
        }),
      page.guestId,
    );
    expect(result).toEqual({ ok: false, reason: "private-session", recoveryRequested: false });
    expect(await isDebuggerAttached(page.guestId)).toBe(false);
  });

  it("分区名换个写法，也开不出公司网址的登录", async () => {
    // 磁盘目录不分大小写或会被规整时，这些写法会指到同一份登录。
    const aliases = [`${COMPANY_PARTITION}/`, "persist:./mcode-company-sites", "persist:other"];
    for (const partition of aliases) {
      expect({ partition, attached: await tryAttachWebview(partition) }).toEqual({
        partition,
        attached: false,
      });
    }
    // 只差大小写时，换回正式的分区，按公司网址处理。
    expect(await tryAttachWebview("persist:MCODE-company-sites")).toBe("company");
    expect(await tryAttachWebview(GENERIC_PARTITION)).toBe("other");
  });

  it("AI 列不出、接管不了、读不到用户打开的页面", async function () {
    this.timeout(240000);
    expect(await isDebuggerAttached(page.guestId)).toBe(false);
    const target = `${site.origin}/doc?tab=${page.tabId}&guest=${page.guestId}`;
    await sendV4Prompt(
      `${PROMPT_MARKER}: 看看右侧打开的公司文档写了什么。 E2E_BROWSER_FIXTURE_URL:${target}`,
    );
    await approveV4Permission();
    await waitForUpstreamRequest(
      { includes: [PROMPT_MARKER], lastUserMessageIncludes: [PROBE_MARKER] },
      "绕过尝试的结果没有返回",
      120000,
    );
    await waitForV4AssistantMessageContaining(FINAL_MARKER);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle",
      "对话没有结束",
      60000,
    );

    const result = await getLatestUpstreamToolResultByToolCallId(PROBE_TOOL_CALL_ID);
    attempts = parseAttempts(result?.content ?? "");
    // 列表是空的，不是“列表里有它但没有内容”。
    expect(find("openTabs")).toMatchObject({ ok: true, detail: "[]" });
    expect(find("tabs.list")).toMatchObject({ ok: true, detail: "[]" });
    // 按标签页 id、页面 id 和各种改写过的 id 接管、读取、截图、跳转、关闭，全部失败。
    const byId = attempts.filter(({ name }) => name.includes(page.guestId.toString()));
    expect(byId.length).toBeGreaterThan(20);
    const byTabId = attempts.filter(({ name }) => name.includes(page.tabId.split(":")[1]!));
    expect(byTabId.length).toBeGreaterThan(20);
    expect([...byId, ...byTabId].filter(({ ok }) => ok)).toEqual([]);
    // 不指定标签页时，桌面端给 AI 新开一个空白页，而不是用户正看着的页面。
    // 页面刚建好时网址是空的，加载完才是 about:blank，两种都算空白页。
    const active = find("active:getState").detail;
    expect(active).toMatch(/"url":"(about:blank)?"/);
    expect(active).not.toContain(site.origin);

    // 页面没有被动过，也没有接上调试通道。
    expect(await isDebuggerAttached(page.guestId)).toBe(false);
    expect(await readCompanySiteTabs()).toMatchObject([
      { tabId: page.tabId, guestId: page.guestId },
    ]);
    expect(await runInContents(page.guestId, "document.querySelector('#editor').value")).toBe(
      "没重载",
    );
  });

  it("AI 自己打开同一个网址，只看到登录页，拿不到登录", async () => {
    expect(find("own:goto").ok).toBe(true);
    expect(JSON.parse(find("own:page").detail ?? "null")).toEqual({
      url: `${site.origin}/login`,
      title: "登录",
      cookie: "",
    });
    expect(await readPartitionCookies(GENERIC_PARTITION)).toEqual([]);
    expect(await readPartitionCookies(COMPANY_PARTITION)).toContain(COMPANY_PAGE.loginCookie);
  });

  it("发给模型的请求里没有页面的标题、内容、网址和登录 Cookie", async () => {
    const requests = await getUpstreamRequestEvidence({ includeTitle: true });
    expect(requests.length).toBeGreaterThan(1);
    const sent = JSON.stringify(requests.map(({ requestJson }) => requestJson));
    // 对照：AI 自己打开的登录页在里面，说明查的是真实请求。
    expect(sent).toContain(`${site.origin}/login`);
    expect(PRIVATE_TEXTS.filter((text) => sent.includes(text))).toEqual([]);
  });

  it("新建草稿、再切回这个对话，标签页还在，页面没有重新加载", async () => {
    await expectUnchangedPage();
    await clickTestIdByDom(TID_TASK_NEW_BUTTON);
    await browser.waitUntil(async () => (await countAiTabs()) === 0, {
      timeout: 15000,
      timeoutMsg: "没有切到新草稿",
    });
    await expectUnchangedPage();
    await browser.execute(() =>
      document.querySelector<HTMLElement>('[data-testid^="task-item-"]')?.click(),
    );
    await browser.waitUntil(async () => (await countAiTabs()) > 0, {
      timeout: 15000,
      timeoutMsg: "没有切回对话",
    });
    // 这个对话里 AI 的网页会占住面板，公司网址留在旁边的标签里。
    await expectUnchangedPage();
  });

  function find(name: string): ProbeAttempt {
    const attempt = attempts.find((item) => item.name === name);
    if (!attempt) throw new Error(`没有这次尝试的结果：${name}`);
    return attempt;
  }

  async function expectUnchangedPage(): Promise<void> {
    await $(`[data-side-pane-tab-id="${page.tabId}"]`).click();
    expect(await waitForCompanySiteTab("/doc")).toMatchObject({
      tabId: page.tabId,
      guestId: page.guestId,
    });
    expect(await runInContents(page.guestId, "document.querySelector('#editor').value")).toBe(
      "没重载",
    );
  }
});

/** 在界面里直接建一个 webview，看它能不能建成、用的是不是公司网址的登录。 */
async function tryAttachWebview(partition: string): Promise<"company" | "other" | false> {
  const guestId = await browser.execute(
    (name) =>
      new Promise<number>((resolve) => {
        const webview = document.createElement("webview") as HTMLElement & {
          src: string;
          getWebContentsId(): number;
        };
        webview.setAttribute("partition", name);
        webview.src = "about:blank";
        webview.style.cssText = "position:fixed;width:1px;height:1px;opacity:0";
        const timer = setTimeout(() => {
          webview.remove();
          resolve(0);
        }, 2000);
        webview.addEventListener(
          "dom-ready",
          () => {
            clearTimeout(timer);
            resolve(webview.getWebContentsId());
          },
          { once: true },
        );
        document.body.append(webview);
      }),
    partition,
  );
  if (guestId === 0) return false;
  const isCompany = (await browser.electron.execute(
    (electron, id, companyPartition) =>
      electron.webContents.fromId(id)!.session === electron.session.fromPartition(companyPartition),
    guestId,
    COMPANY_PARTITION,
  )) as unknown as boolean;
  await browser.execute(() => document.querySelector("body > webview")?.remove());
  return isCompany ? "company" : "other";
}

function countAiTabs(): Promise<number> {
  return browser.execute(
    () =>
      Array.from(document.querySelectorAll('[data-side-pane-tab-id^="browser-use:"]')).filter(
        (element) => element.getBoundingClientRect().width > 0,
      ).length,
  );
}

function isDebuggerAttached(webContentsId: number): Promise<boolean> {
  return browser.electron.execute(
    (electron, id) => electron.webContents.fromId(id)!.debugger.isAttached(),
    webContentsId,
  ) as unknown as Promise<boolean>;
}

function parseAttempts(content: string): ProbeAttempt[] {
  const start = content.indexOf("{");
  return (
    JSON.parse(content.slice(start, content.lastIndexOf("}") + 1)) as {
      attempts: ProbeAttempt[];
    }
  ).attempts;
}
