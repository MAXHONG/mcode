import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TID_COMPANY_SITE_VIEW,
  TID_COMPANY_SITE_WEBVIEW,
  TID_SIDE_PANE_TOGGLE,
} from "@mcode/shared/test-ids";
import forge from "node-forge";
import { seedSettings } from "./desktop-app.js";
import { reloadElectronSessionPreservingBrowserProfile } from "./e2e-electron-reload.js";

/**
 * 公司网址 E2E 共用的假站点（“星河科技”）和操作。
 *
 * 公司网址只允许 https，站点证书由每次运行临时生成的 CA 签发，
 * 再通过产品自己的“自定义 CA 证书”设置让应用信任它，不改产品里的证书校验。
 */
export const COMPANY_PAGE = {
  /** 登录后服务器才会给出的内容；任何一项出现在 AI 能看到的地方都算泄露。 */
  title: "星河科技 第三季度销售周报",
  body: "华东区完成 86%，回款 1240 万",
  room: "room-9f3a71",
  loginCookie: "xinghe_login",
  sessionCookie: "xinghe_session",
} as const;

export const COMPANY_PARTITION = "persist:mcode-company-sites";
export const GENERIC_PARTITION = "persist:mcode-embedded-browser";

const SITE_IDS = { doc: "e2e-doc", approval: "e2e-approval" } as const;

export interface CompanySiteFixture {
  origin: string;
  /** 每个路径被请求的次数；页面重新加载会让它增加。 */
  hits: Map<string, number>;
  close(): Promise<void>;
}

export interface CompanySiteTabSnapshot {
  tabId: string;
  guestId: number;
  url: string;
  visible: boolean;
}

/** 启动假站点、写入设置并重启应用：证书和代理策略只在启动时读取。 */
export async function startCompanySites(): Promise<CompanySiteFixture> {
  const { caPem, certPem, keyPem } = createCertificates();
  const directory = await mkdtemp(join(tmpdir(), "mcode-e2e-company-sites-"));
  const caCertPath = join(directory, "ca.pem");
  await writeFile(caCertPath, caPem, "utf8");
  const hits = new Map<string, number>();
  const server = createServer({ cert: certPem, key: keyPem }, (request, response) =>
    respond(request, response, hits),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await reloadElectronSessionPreservingBrowserProfile(browser, {
    afterElectronProcessExit: async () => {
      await seedSettings({
        httpProxyCaCertPath: caCertPath,
        companySites: [
          { id: SITE_IDS.doc, name: "销售周报", url: `${origin}/doc` },
          { id: SITE_IDS.approval, name: "审批系统", url: `${origin}/approval` },
        ],
      });
    },
  });
  return {
    origin,
    hits,
    close: async () => {
      await closeServer(server);
      await rm(directory, { force: true, recursive: true });
    },
  };
}

/** 从右侧面板的新标签页打开保存过的网址，和用户的操作一致。 */
export async function openSavedCompanySite(site: keyof typeof SITE_IDS): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (itemId, toggleTestId) => {
          const visible = (selector: string) =>
            Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
              (element) => element.getBoundingClientRect().width > 0,
            );
          const item = visible(`[data-side-pane-open-tab-item="${itemId}"]`);
          if (item) {
            item.click();
            return true;
          }
          (
            visible("[data-side-pane-add-trigger]") ?? visible(`[data-testid="${toggleTestId}"]`)
          )?.click();
          return false;
        },
        `company-site:${SITE_IDS[site]}`,
        TID_SIDE_PANE_TOGGLE,
      ),
    { timeout: 20000, interval: 600, timeoutMsg: "新标签页里没有出现保存过的公司网址" },
  );
}

/** 在新标签页的输入框里输入网址或文件名，回车打开第一个结果。 */
export async function openFromLauncher(query: string, kind: "url" | "file" = "url"): Promise<void> {
  const input = '[role="tabpanel"][data-state="active"] [data-testid="new-tab-search"]';
  await browser.waitUntil(
    () =>
      browser.execute(
        (selector, toggleTestId) => {
          const visible = (query: string) =>
            Array.from(document.querySelectorAll<HTMLElement>(query)).find(
              (element) => element.getBoundingClientRect().width > 0,
            );
          if (visible(selector)) return true;
          (
            visible("[data-side-pane-add-trigger]") ?? visible(`[data-testid="${toggleTestId}"]`)
          )?.click();
          return false;
        },
        input,
        TID_SIDE_PANE_TOGGLE,
      ),
    { timeout: 20000, interval: 600, timeoutMsg: "没有出现新标签页的输入框" },
  );
  await $(input).setValue(query);
  await browser.waitUntil(
    async () => {
      const result = await $(`[data-testid="new-tab-result-${kind}"]`);
      return (await result.isExisting()) && (await result.getText()).includes(query);
    },
    { timeout: 30000, timeoutMsg: `新标签页里没有搜到：${query}` },
  );
  await browser.keys("Enter");
}

export async function closeCompanySiteTabs(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const close = document.querySelector<HTMLElement>(
          '[data-side-pane-tab-id^="company-site:"] button',
        );
        close?.click();
        return !close;
      }),
    { timeout: 20000, interval: 200, timeoutMsg: "公司网址标签页没有关完" },
  );
}

export async function readCompanySiteTabs(): Promise<CompanySiteTabSnapshot[]> {
  return browser.execute(
    (viewTestId, webviewTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${viewTestId}"]`)).map(
        (view) => {
          const webview = view.querySelector<
            HTMLElement & { getURL(): string; getWebContentsId(): number }
          >(`[data-testid="${webviewTestId}"]`);
          const read = <T>(run: () => T | undefined, fallback: T) => {
            try {
              return run() ?? fallback;
            } catch {
              return fallback;
            }
          };
          return {
            tabId: view.dataset.companySiteTabId ?? "",
            guestId: read(() => webview?.getWebContentsId(), 0),
            url: read(() => webview?.getURL(), ""),
            visible:
              view.getBoundingClientRect().width > 0 &&
              getComputedStyle(view).visibility === "visible",
          };
        },
      ),
    TID_COMPANY_SITE_VIEW,
    TID_COMPANY_SITE_WEBVIEW,
  );
}

export async function waitForCompanySiteTab(
  path: string,
  timeout = 30000,
): Promise<CompanySiteTabSnapshot> {
  let latest: CompanySiteTabSnapshot[] = [];
  const find = () => latest.find((tab) => tab.visible && pathOf(tab.url) === path);
  try {
    await browser.waitUntil(
      async () => {
        latest = await readCompanySiteTabs();
        return find() !== undefined;
      },
      { timeout },
    );
  } catch (error) {
    throw new Error(`没有等到公司网址页面 ${path}: ${JSON.stringify(latest)}`, { cause: error });
  }
  return find()!;
}

/** 在公司网址页面里执行脚本；带用户操作标记，页面才能打开弹窗。 */
export function runInContents<T>(webContentsId: number, script: string): Promise<T> {
  return browser.electron.execute(
    (electron, id, code) => electron.webContents.fromId(id)!.executeJavaScript(code, true),
    webContentsId,
    script,
  ) as unknown as Promise<T>;
}

export async function signInToDocument(): Promise<CompanySiteTabSnapshot> {
  const login = await waitForCompanySiteTab("/login");
  await runInContents(login.guestId, "document.querySelector('#sign-in').click(); null");
  return waitForCompanySiteTab("/doc");
}

/** 分区里的 Cookie 名称；没有有效期的加上“(会话)”。 */
export function readPartitionCookies(partition: string): Promise<string[]> {
  return browser.electron.execute(async (electron, name) => {
    const cookies = await electron.session.fromPartition(name).cookies.get({});
    return cookies.map((cookie) => `${cookie.name}${cookie.session ? "(会话)" : ""}`).sort();
  }, partition) as unknown as Promise<string[]>;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function respond(
  request: IncomingMessage,
  response: ServerResponse,
  hits: Map<string, number>,
): void {
  const url = new URL(request.url ?? "/", "https://127.0.0.1");
  hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
  const cookie = request.headers.cookie ?? "";
  const page = (title: string, body: string) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      `<!doctype html><html lang="zh-CN"><head><title>${title}</title></head><body>${body}</body></html>`,
    );
  };
  const redirect = (location: string, cookies: string[] = []) => {
    response.writeHead(302, {
      location,
      ...(cookies.length > 0 ? { "set-cookie": cookies } : {}),
    });
    response.end();
  };

  switch (url.pathname) {
    case "/doc":
      if (!cookie.includes(`${COMPANY_PAGE.loginCookie}=1`)) return redirect("/login");
      if (!url.searchParams.has("room")) return redirect(`/doc?room=${COMPANY_PAGE.room}`);
      return page(
        COMPANY_PAGE.title,
        `<h1>第三季度销售周报</h1><p>${COMPANY_PAGE.body}</p><textarea id="editor"></textarea>`,
      );
    case "/login":
      return page(
        "登录",
        `<h1>统一登录</h1><button id="sign-in" onclick="location.href='/login/done'">登录</button>`,
      );
    case "/login/done":
      return redirect("/doc", [
        `${COMPANY_PAGE.loginCookie}=1; Max-Age=864000; Path=/; Secure`,
        `${COMPANY_PAGE.sessionCookie}=1; Path=/; Secure`,
      ]);
    case "/approval":
      return page(
        "审批系统",
        `<p id="user">未登录</p>
<button id="open-login" onclick="window.open('/popup-login','login','width=420,height=480')">登录</button>
<a id="new-tab" target="_blank" href="/detail">查看详情</a>
<a id="download" target="_blank" href="/download?name=attachment">下载附件</a>
<button id="export" onclick="window.open('/download?name=export')">导出</button>
<form method="post" target="_blank" action="/download?name=form"><button id="submit">导出全部</button></form>
<a id="empty" target="_blank" href="/empty">标记已读</a>
<script>
addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  document.querySelector("#user").textContent = event.data;
});
</script>`,
      );
    case "/popup-login":
      return page(
        "登录",
        `<button id="confirm" onclick="window.opener.postMessage('张三', location.origin); window.close()">确认</button>`,
      );
    case "/detail":
      return page("审批详情", "<h1>审批详情</h1>");
    case "/document/edit":
      return page(`文档 ${url.searchParams.get("dentryKey")}`, "<h1>文档</h1>");
    case "/oa":
      return page("办公系统", "<h1>办公系统</h1>");
    case "/download":
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${url.searchParams.get("name")}.txt"`,
      });
      return void response.end("星河科技报表");
    case "/empty":
      response.writeHead(204);
      return void response.end();
    default:
      response.writeHead(404);
      response.end();
  }
}

function createCertificates(): { caPem: string; certPem: string; keyPem: string } {
  const issuer = [{ name: "commonName", value: "Mcode E2E CA" }];
  const issuerKeys = forge.pki.rsa.generateKeyPair(2048);
  const issue = (
    subject: typeof issuer,
    publicKey: object,
    extensions: { name: string; [option: string]: unknown }[],
  ) => {
    const certificate = forge.pki.createCertificate();
    certificate.publicKey = publicKey;
    certificate.serialNumber = `01${randomBytes(8).toString("hex")}`;
    certificate.validity.notBefore = new Date(Date.now() - 3_600_000);
    certificate.validity.notAfter = new Date(Date.now() + 86_400_000);
    certificate.setSubject(subject);
    certificate.setIssuer(issuer);
    certificate.setExtensions(extensions);
    certificate.sign(issuerKeys.privateKey, forge.md.sha256.create());
    return forge.pki.certificateToPem(certificate);
  };
  const siteKeys = forge.pki.rsa.generateKeyPair(2048);
  return {
    caPem: issue(issuer, issuerKeys.publicKey, [
      { name: "basicConstraints", cA: true, critical: true },
      { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
    ]),
    certPem: issue([{ name: "commonName", value: "127.0.0.1" }], siteKeys.publicKey, [
      { name: "basicConstraints", cA: false },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] },
    ]),
    keyPem: forge.pki.privateKeyToPem(siteKeys.privateKey),
  };
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
