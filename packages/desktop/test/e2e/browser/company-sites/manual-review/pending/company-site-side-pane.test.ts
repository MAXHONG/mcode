import { createWriteStream } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  TID_COMPANY_SITE_FAILURE,
  TID_COMPANY_SITE_VIEW,
  TID_LIBRARY_DETAIL_BACK,
  TID_LIBRARY_DETAIL_OPEN_URL,
  TID_LIBRARY_DOCUMENT_ITEM,
  TID_LIBRARY_FIELD,
  TID_LIBRARY_FILE_INPUT,
  TID_LIBRARY_OPEN,
  TID_LIBRARY_PAGE,
  TID_LIBRARY_TAB,
  TID_TASK_NEW_BUTTON,
  testId,
} from "@mcode/shared/test-ids";
import yazl from "yazl";
import {
  closeCompanySiteTabs,
  COMPANY_PARTITION,
  GENERIC_PARTITION,
  openFromLauncher,
  openSavedCompanySite,
  readCompanySiteTabs,
  runInContents,
  signInToDocument,
  startCompanySites,
  waitForCompanySiteTab,
  type CompanySiteFixture,
  type CompanySiteTabSnapshot,
} from "#e2e/helpers/company-sites";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import {
  clearAppData,
  clickTestIdByDom,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
} from "#e2e/helpers/desktop-app";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

type ElectronMock = Awaited<ReturnType<typeof browser.electron.mock>>;

const DRAFT_TEXT = "正在编辑，还没保存";
const WORD_FILE = "e2e-company-link.docx";
const WORD_LINK_TEXT = "销售周报原文";

declare global {
  var __companySiteDownloads: { cancel: boolean; states: string[]; restore(): void } | undefined;
}

describe("公司网址和资料库、对话并排", () => {
  let site: CompanySiteFixture;
  let documents: string;
  let page: CompanySiteTabSnapshot;
  let openExternal: ElectronMock;
  let wordUrl: string;

  before(async () => {
    documents = await mkdtemp(join(tmpdir(), "mcode-e2e-company-library-"));
    await writeFile(join(documents, "销售周报.md"), "# 销售周报\n\n星河科技第三季度。\n");
    await writeFile(join(documents, "周报附录.md"), "# 周报附录\n\n和周报是同一个在线文档。\n");
    site = await startCompanySites();
    wordUrl = `${site.origin}/document/edit?dentryKey=word`;
    // 文件名搜索第一次用到时才建索引，文件要先放好。
    await writeWordFile(join(DEFAULT_WORKSPACE, WORD_FILE), wordUrl);
    await prepareConversationE2E({ skipProvider: true });
    await pinE2ELocale("zh-CN");
    openExternal = await browser.electron.mock("shell", "openExternal");
  });

  after(async () => {
    await browser.electron.execute(() => globalThis.__companySiteDownloads?.restore());
    await browser.electron.restoreAllMocks();
    await site.close();
    await rm(join(DEFAULT_WORKSPACE, WORD_FILE), { force: true });
    await rm(documents, { force: true, recursive: true });
    await clearAppData();
  });

  it("资料库里点原文链接，在右侧打开，资料库还在左边", async () => {
    await clickTestIdByDom(TID_LIBRARY_OPEN);
    await importDocuments([join(documents, "销售周报.md"), join(documents, "周报附录.md")]);
    await clickTestIdByDom(testId(TID_LIBRARY_TAB, "documents"), { timeout: 30000 });
    await setSourceUrl("销售周报", `${site.origin}/doc?from=team`);
    await clickTestIdByDom(TID_LIBRARY_DETAIL_OPEN_URL);
    page = await signInToDocument();

    const layout = await browser.execute((pageTestId) => {
      const box = document.querySelector(`[data-testid="${pageTestId}"]`)?.getBoundingClientRect();
      return { left: box?.left ?? 0, right: box?.right ?? 0, width: box?.width ?? 0 };
    }, TID_LIBRARY_PAGE);
    expect(layout.width).toBeGreaterThan(200);
    expect(await readPaneLeft()).toBeGreaterThanOrEqual(layout.right - 1);
    await expect(openExternal).not.toHaveBeenCalled();
  });

  it("同一个文档再点一次、多了来源标记和标题定位再点，都只切到已有标签页", async () => {
    await runInContents(page.guestId, `document.querySelector('#editor').value='${DRAFT_TEXT}'`);
    await clickTestIdByDom(TID_LIBRARY_DETAIL_OPEN_URL);
    await clickTestIdByDom(TID_LIBRARY_DETAIL_BACK);
    await setSourceUrl("周报附录", `${site.origin}/doc?from=team&utm_source=mail#part-2`);
    await clickTestIdByDom(TID_LIBRARY_DETAIL_OPEN_URL);
    await browser.pause(1000);
    await expectSamePage();
  });

  it("换到新草稿、再从新标签页打开，标签页还在，页面没有重新加载", async () => {
    await clickTestIdByDom(TID_TASK_NEW_BUTTON);
    await waitForCompanySiteTab("/doc");
    await expectSamePage();
    await clickTestIdByDom(TID_LIBRARY_OPEN);
    await waitForCompanySiteTab("/doc");
    await clickTestIdByDom(TID_TASK_NEW_BUTTON);
    await openSavedCompanySite("doc");
    await browser.pause(1000);
    await expectSamePage();
  });

  it("页面里的新标签页链接在右侧再开一个，不去系统浏览器", async () => {
    await openSavedCompanySite("approval");
    const approval = await waitForCompanySiteTab("/approval");
    // 刚打开的标签页没有上一页，后退不能退到空白页。
    await browser.waitUntil(async () => (await readToolbarButton("刷新")) === "enabled", {
      timeout: 15000,
      timeoutMsg: "公司网址的工具栏没有出现",
    });
    expect(await readToolbarButton("后退")).toBe("disabled");
    await runInContents(approval.guestId, "document.querySelector('#new-tab').click(); null");
    await waitForCompanySiteTab("/detail");
    expect((await readCompanySiteTabs()).map((tab) => new URL(tab.url).pathname)).toEqual([
      "/doc",
      "/approval",
      "/detail",
    ]);
    await expect(openExternal).not.toHaveBeenCalled();
  });

  it("页面里有没保存的内容时，刷新先问一句", async () => {
    const [detail] = (await readCompanySiteTabs()).filter((tab) => tab.visible);
    await runInContents(
      detail!.guestId,
      "addEventListener('beforeunload', (event) => event.preventDefault()); window.__edited = true",
    );
    const isKept = () => runInContents<boolean>(detail!.guestId, "window.__edited === true");

    const prompt = await browser.electron.mock("dialog", "showMessageBoxSync");
    await prompt.mockReturnValue(0);
    await clickReload();
    await browser.waitUntil(async () => (await countCalls(prompt)) === 1, {
      timeout: 15000,
      timeoutMsg: "刷新时没有询问是否离开",
    });
    expect(await isKept()).toBe(true);

    await prompt.mockReturnValue(1);
    await clickReload();
    await browser.waitUntil(async () => !(await isKept().catch(() => true)), {
      timeout: 15000,
      timeoutMsg: "选择离开后页面没有刷新",
    });
  });

  it("只靠参数或路由锚点区分的两个文档各开各的，再点只切过去", async () => {
    await closeCompanySiteTabs();
    const edit = `${site.origin}/document/edit?dentryKey=`;
    const route = `${site.origin}/oa#/detail/`;
    for (const url of [`${edit}A`, `${edit}B`, `${route}1`, `${route}2`]) {
      await openFromLauncher(url);
      await waitForShownUrl(url);
    }
    for (const url of [`${edit}A`, `${route}1`, `${route}2`, `${edit}B`]) {
      await openFromLauncher(url);
      await waitForShownUrl(url);
    }
    // 标题定位不算另一个文档。
    await openFromLauncher(`${edit}B#part-2`);
    await browser.pause(1000);
    await waitForShownUrl(`${edit}B`);
    expect(await readCompanySiteTabs()).toHaveLength(4);
    expect(site.hits.get("/document/edit")).toBe(2);
    expect(site.hits.get("/oa")).toBe(2);
  });

  it("钉钉文档只差参数时仍是一个标签页", async () => {
    await closeCompanySiteTabs();
    await answerDingTalkLocally();
    try {
      const url = "https://alidocs.dingtalk.com/i/nodes/e2eXingheWeekly";
      await openFromLauncher(`${url}?utm_scene=team_space`);
      const opened = await waitForCompanySiteTab("/i/nodes/e2eXingheWeekly");
      await openFromLauncher(`${url}?iframeQuery=sheet2#/part`);
      await browser.pause(1000);
      expect(await readCompanySiteTabs()).toEqual([opened]);
    } finally {
      await browser.electron.execute(
        (electron, name) => electron.session.fromPartition(name).protocol.unhandle("https"),
        COMPANY_PARTITION,
      );
    }
  });

  it("在新标签页打开的下载每次都下载，不留下空标签页，回到来源标签页", async () => {
    await closeCompanySiteTabs();
    await openSavedCompanySite("approval");
    const source = await waitForCompanySiteTab("/approval");
    // 来源不是最后一个标签页，回错地方时能看出来。
    await openFromLauncher(`${site.origin}/detail`);
    await waitForCompanySiteTab("/detail");
    await openSavedCompanySite("approval");
    await waitForCompanySiteTab("/approval");
    await collectDownloads(documents);

    const download = async (selector: string, state: string) => {
      const before = await readDownloadStates();
      await runInContents(source.guestId, `document.querySelector('${selector}').click(); null`);
      await browser.waitUntil(async () => (await readDownloadStates()).length > before.length, {
        timeout: 15000,
        timeoutMsg: `没有下载：${selector}`,
      });
      expect(await readDownloadStates()).toEqual([...before, state]);
    };
    const expectBackAtSource = async () => {
      await browser.waitUntil(async () => (await readCompanySiteTabs()).length === 2, {
        timeout: 15000,
        timeoutMsg: "下载用的标签页没有关掉",
      });
      expect(await waitForCompanySiteTab("/approval")).toEqual(source);
      expect(await browser.execute(() => document.body.innerText)).toContain("已开始下载");
    };

    await download("#download", "completed");
    await expectBackAtSource();
    await download("#download", "completed");
    await expectBackAtSource();
    await download("#export", "completed");
    await expectBackAtSource();
    const saved = join(documents, "downloads");
    expect((await readdir(saved)).sort()).toEqual([
      "0-attachment.txt",
      "1-attachment.txt",
      "2-export.txt",
    ]);
    expect(await readFile(join(saved, "1-attachment.txt"), "utf8")).toBe("星河科技报表");

    // 提交表单打开的是小窗口，下载以后也要关掉。
    await download("#submit", "completed");
    await browser.waitUntil(async () => (await countPopups()) === 0, {
      timeout: 15000,
      timeoutMsg: "只用来下载的小窗口没有关掉",
    });

    await browser.electron.execute(() => {
      globalThis.__companySiteDownloads!.cancel = true;
    });
    await download("#download", "cancelled");
    await expectBackAtSource();
    expect(await runInContents(source.guestId, "document.title")).toBe("审批系统");
  });

  it("网站没有返回页面时写明原因，不一直转圈", async () => {
    const source = await waitForCompanySiteTab("/approval");
    await runInContents(source.guestId, "document.querySelector('#empty').click(); null");
    const failure = await $(`[data-testid="${TID_COMPANY_SITE_FAILURE}"]`);
    await failure.waitForDisplayed({ timeout: 15000 });
    expect(await failure.getText()).toContain("网站没有返回可以显示的页面");
  });

  it("飞书的登录、开放平台和官网不进公司网址标签页", async () => {
    await closeCompanySiteTabs();
    await clickTestIdByDom(TID_LIBRARY_OPEN);
    await clickTestIdByDom(testId(TID_LIBRARY_TAB, "documents"), { timeout: 30000 });
    await openExternal.mockClear();
    const urls = [
      "https://accounts.feishu.cn/accounts/page/login",
      "https://open.larksuite.com/app",
      "https://www.feishu.cn/product",
    ];
    for (const url of urls) {
      await setSourceUrl("周报附录", url);
      await clickTestIdByDom(TID_LIBRARY_DETAIL_OPEN_URL);
      await clickTestIdByDom(TID_LIBRARY_DETAIL_BACK);
    }
    await browser.waitUntil(async () => (await countCalls(openExternal)) === urls.length, {
      timeout: 15000,
      timeoutMsg: "官方网址没有交给系统浏览器",
    });
    expect(openExternal.mock.calls.map(([url]) => url)).toEqual(urls);
    expect(await readCompanySiteTabs()).toEqual([]);
    await clickTestIdByDom(TID_TASK_NEW_BUTTON);
  });

  it("Word 预览里的公司网址开公司网址标签页，不进通用内置浏览器", async () => {
    // 新建的任务没有选项目，搜不到项目里的文件。
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await openFromLauncher(WORD_FILE, "file");
    const link = await $('[data-office-preview-kind="docx"]').$(`a*=${WORD_LINK_TEXT}`);
    await link.waitForDisplayed({ timeout: 30000 });
    await link.click();
    await waitForShownUrl(wordUrl);
    expect(await countPagesIn(GENERIC_PARTITION)).toBe(0);
  });

  async function expectSamePage(): Promise<void> {
    const tabs = await readCompanySiteTabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ tabId: page.tabId, guestId: page.guestId, visible: true });
    expect(await runInContents(page.guestId, "document.querySelector('#editor').value")).toBe(
      DRAFT_TEXT,
    );
  }
});

async function waitForShownUrl(url: string): Promise<void> {
  await browser.waitUntil(
    async () => (await readCompanySiteTabs()).some((tab) => tab.visible && tab.url === url),
    { timeout: 30000, timeoutMsg: `右侧显示的不是 ${url}` },
  );
}

/** 真实的钉钉网址由假页面代答，测试不访问外网。 */
function answerDingTalkLocally(): Promise<void> {
  return browser.electron.execute((electron, partition) => {
    electron.session.fromPartition(partition).protocol.handle(
      "https",
      () =>
        new Response("<!doctype html><title>dingtalk</title>", {
          headers: { "content-type": "text/html" },
        }),
    );
  }, COMPANY_PARTITION) as unknown as Promise<void>;
}

/** 代替系统的保存窗口：选好位置，或像用户一样取消。 */
async function collectDownloads(directory: string): Promise<void> {
  await browser.electron.execute(
    (electron, partition, folder) => {
      const target = electron.session.fromPartition(partition);
      const probe = {
        cancel: false,
        states: [] as string[],
        restore: () => {
          target.off("will-download", onDownload);
        },
      };
      let count = 0;
      const onDownload = (_event: Electron.Event, item: Electron.DownloadItem) => {
        item.once("done", (_done, state) => probe.states.push(state));
        if (probe.cancel) setImmediate(() => item.cancel());
        else item.setSavePath(`${folder}/downloads/${count++}-${item.getFilename()}`);
      };
      target.on("will-download", onDownload);
      globalThis.__companySiteDownloads = probe;
    },
    COMPANY_PARTITION,
    directory,
  );
}

function readDownloadStates(): Promise<string[]> {
  return browser.electron.execute(
    () => globalThis.__companySiteDownloads?.states ?? [],
  ) as unknown as Promise<string[]>;
}

function countPopups(): Promise<number> {
  return browser.electron.execute(
    (electron) =>
      electron.BrowserWindow.getAllWindows().filter((item) => item.getParentWindow()).length,
  ) as unknown as Promise<number>;
}

function countPagesIn(partition: string): Promise<number> {
  return browser.electron.execute((electron, name) => {
    const target = electron.session.fromPartition(name);
    return electron.webContents.getAllWebContents().filter(({ session }) => session === target)
      .length;
  }, partition) as unknown as Promise<number>;
}

/** 只有一个链接的最小 Word 文档。 */
async function writeWordFile(path: string, url: string): Promise<void> {
  const schemas = "http://schemas.openxmlformats.org";
  const relationship = `${schemas}/officeDocument/2006/relationships`;
  const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${schemas}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${word}"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${schemas}/package/2006/relationships"><Relationship Id="r1" Type="${relationship}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${schemas}/package/2006/relationships"><Relationship Id="r1" Type="${relationship}/hyperlink" Target="${url}" TargetMode="External"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="${schemas}/wordprocessingml/2006/main" xmlns:r="${relationship}"><w:body><w:p><w:hyperlink r:id="r1"><w:r><w:t>${WORD_LINK_TEXT}</w:t></w:r></w:hyperlink></w:p></w:body></w:document>`,
  };
  const archive = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) {
    archive.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${content}`), name);
  }
  archive.end();
  await pipeline(archive.outputStream, createWriteStream(path));
}

async function countCalls(mock: ElectronMock): Promise<number> {
  await mock.update();
  return mock.mock.calls.length;
}

function readToolbarButton(label: string): Promise<"enabled" | "disabled" | null> {
  return browser.execute(
    (viewTestId, name) => {
      const button = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${viewTestId}"]`),
      )
        .find((view) => view.getBoundingClientRect().width > 0)
        ?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
      return button ? (button.disabled ? "disabled" : "enabled") : null;
    },
    TID_COMPANY_SITE_VIEW,
    label,
  );
}

function clickReload(): Promise<void> {
  return browser.execute(
    (viewTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${viewTestId}"]`))
        .find((view) => view.getBoundingClientRect().width > 0)
        ?.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')
        ?.click(),
    TID_COMPANY_SITE_VIEW,
  );
}

async function importDocuments(paths: string[]): Promise<void> {
  const input = await $(`[data-testid="${TID_LIBRARY_FILE_INPUT}"]`);
  await input.waitForExist({ timeout: 15000 });
  await input.addValue(paths.join("\n"));
}

async function setSourceUrl(title: string, url: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (itemTestId, text) => {
          const item = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid="${itemTestId}"]`),
          ).find((element) => element.textContent?.includes(text));
          item?.click();
          return Boolean(item);
        },
        TID_LIBRARY_DOCUMENT_ITEM,
        title,
      ),
    { timeout: 30000, timeoutMsg: `资料库里没有出现：${title}` },
  );
  const field = await $(`[data-testid="${testId(TID_LIBRARY_FIELD, "sourceUrl")}"]`);
  await field.waitForExist({ timeout: 15000 });
  await (await field.$('button[aria-label^="修改"]')).click();
  const editor = await field.$("input,textarea");
  await editor.setValue(url);
  await browser.keys("Enter");
  await browser.waitUntil(async () => (await field.getText()).includes(url), {
    timeout: 15000,
    timeoutMsg: "来源链接没有保存",
  });
}

function readPaneLeft(): Promise<number> {
  return browser.execute(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-company-site-tab-id]"))
        .map((element) => element.getBoundingClientRect())
        .find((box) => box.width > 0)?.left ?? -1,
  );
}
