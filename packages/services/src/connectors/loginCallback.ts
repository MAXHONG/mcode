import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ConnectorError } from "@mcode/shared";

const HOST = "127.0.0.1";
const PATH = "/connectors/callback";
const MAX_CODE_CHARS = 4_096;
/** 回应已经写出去，仍不断开的连接最多留这么久。 */
const LINGER_MS = 1_000;
/** Mcode 窗口里的登录页带着它；系统浏览器没有。 */
const IN_APP = /\bElectron\//u;

/** 停在回调地址上的浏览器看到什么。都是固定的文字，最多带一个整数。 */
export type CallbackPage =
  | { kind: "step-done" }
  | { kind: "connected" }
  | { kind: "partial"; missing: number }
  | { kind: "checking"; remaining: number }
  | { kind: "failed" }
  | { kind: "cancelled" };

export type CallbackAnswer = { kind: "next"; url: string } | { kind: "page"; page: CallbackPage };

/**
 * 等浏览器带着授权码跳回来。只认这次登录的 state，用过一次就作废。收到之后先不回应浏览器：这次登录
 * 有了下一步，直接带它过去，授权码也不留在地址栏里。
 */
export interface LoginCallback {
  readonly redirectUri: string;
  readonly state: string;
  readonly code: Promise<string>;
  /** 用户粘贴的整段地址；不是这次登录的抛 login-address-mismatch，登录继续等。 */
  submit(address: string): void;
  /**
   * 回应停着的浏览器；next 的地址由调用方核对过是官方的。没有浏览器在等（粘贴的地址、在 Mcode 窗口里
   * 登录、已经回应过或自己关了）时返回 false。
   */
  reply(answer: CallbackAnswer): boolean;
  close(): void;
}

export async function listenForCallback(): Promise<LoginCallback> {
  const state = randomBytes(32).toString("base64url");
  const code = Promise.withResolvers<string>();
  // 登录可能在开始等待之前就取消了，这时没有人接住错误。
  code.promise.catch(() => undefined);
  let used = false;
  let waiting: ServerResponse | null = null;

  const receive = (params: URLSearchParams): boolean => {
    const given = params.getAll("state");
    if (used || given.length !== 1 || !sameText(given[0]!, state)) return false;
    used = true;
    const error = params.get("error");
    // 标准参数是 code；有的平台只给 authCode。
    const value = params.get("code") ?? params.get("authCode");
    if (error !== null)
      code.reject(new ConnectorError(error === "access_denied" ? "login-denied" : "login-failed"));
    else if (!value || value.length > MAX_CODE_CHARS)
      code.reject(new ConnectorError("login-failed"));
    else code.resolve(value);
    return true;
  };

  const server = createServer((request, response) => {
    const origin = `http://${HOST}:${port}`;
    const url = URL.canParse(request.url ?? "", origin) ? new URL(request.url!, origin) : null;
    const known = url?.origin === origin && url.pathname === PATH;
    // 核对 Host：别的网页把自己的域名指到 127.0.0.1 时，不能从这里看出正在登录。
    if (request.method !== "GET" || !known || request.headers.host !== `${HOST}:${port}`)
      return sendPage(response, 404, UNKNOWN_PAGE);
    if (!receive(url.searchParams)) return sendPage(response, 400, UNKNOWN_PAGE);
    // Mcode 窗口里的登录页由界面按步骤换，这里再跳一次会让同一页加载两遍。
    if (IN_APP.test(request.headers["user-agent"] ?? ""))
      return sendPage(response, 200, RECEIVED_PAGE);
    waiting = response;
    response.once("close", () => {
      if (waiting === response) waiting = null;
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const redirectUri = `http://${HOST}:${port}${PATH}`;

  const reply = (answer: CallbackAnswer): boolean => {
    const response = waiting;
    waiting = null;
    if (!response) return false;
    if (answer.kind === "page") sendPage(response, 200, pageOf(answer.page));
    else response.writeHead(303, { ...HEADERS, Location: answer.url }).end();
    return true;
  };

  return {
    redirectUri,
    state,
    code: code.promise,
    submit(address) {
      const text = address.trim();
      // 逐字比较前缀，不做任何归一：协议、主机、端口、路径都必须和登记的一样。
      const matches = text.startsWith(`${redirectUri}?`) && URL.canParse(text);
      if (!matches || !receive(new URL(text).searchParams))
        throw new ConnectorError("login-address-mismatch");
    },
    reply,
    close() {
      // 还停着的浏览器不能拖住退出。
      reply({ kind: "page", page: { kind: "cancelled" } });
      server.close();
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), LINGER_MS).unref();
    },
  };
}

function sameText(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 地址栏里有一次性授权码，因此不缓存，也不带给别的网站。 */
const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  Connection: "close",
};

function sendPage(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    ...HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  response.end(body);
}

/** 固定内容，不回显任何参数。 */
function page(chinese: string, english: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<title>Mcode</title>
</head>
<body>
<h1>Mcode</h1>
<p>${chinese}</p>
<p lang="en">${english}</p>
</body>
</html>
`;
}

function pageOf(result: CallbackPage): string {
  switch (result.kind) {
    case "step-done":
      return page(
        "这一步已经完成，请回到 Mcode 继续下一步。这个页面可以关掉了。",
        "This step is done. Return to Mcode for the next one. You can close this page.",
      );
    case "connected":
      return page(
        "已经连接好了，请回到 Mcode。这个页面可以关掉了。",
        "You are connected. Return to Mcode. You can close this page.",
      );
    case "partial":
      return page(
        `已经连接，还有 ${result.missing} 项没有授权，请回到 Mcode 查看。这个页面可以关掉了。`,
        `You are connected, but not everything was approved (still missing: ${result.missing}). Return to Mcode for details. You can close this page.`,
      );
    case "checking":
      return result.remaining > 0
        ? page(
            `Mcode 还在核对，请回到 Mcode 看结果。后面还有 ${result.remaining} 项要同意。`,
            `Mcode is still checking. Return to Mcode for the result. Approvals still to come: ${result.remaining}.`,
          )
        : page(
            "Mcode 还在核对，请回到 Mcode 看结果。",
            "Mcode is still checking. Return to Mcode for the result.",
          );
    case "failed":
      return page(
        "这次没有连接成功，请回到 Mcode 查看原因。这个页面可以关掉了。",
        "The connection did not succeed. Return to Mcode to see why. You can close this page.",
      );
    case "cancelled":
      return page(
        "登录已经取消。这个页面可以关掉了。",
        "The sign-in was cancelled. You can close this page.",
      );
  }
}

const RECEIVED_PAGE = page("已经收到，Mcode 正在继续。", "Received. Mcode is continuing.");
const UNKNOWN_PAGE = page(
  "这个地址已经用过，或者不属于正在进行的登录。请回到 Mcode 看进度。",
  "This address has already been used, or does not belong to a sign-in in progress. Return to Mcode to see where it is.",
);
