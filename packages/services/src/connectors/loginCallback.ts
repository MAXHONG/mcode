import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ConnectorError } from "@mcode/shared";

const HOST = "127.0.0.1";
const PATH = "/connectors/callback";
const MAX_CODE_CHARS = 4_096;
/** 完成页已经写出去，仍不断开的连接最多留这么久。 */
const LINGER_MS = 1_000;

/** 等浏览器带着授权码跳回来。只认这次登录的 state，用过一次就作废。 */
export interface LoginCallback {
  readonly redirectUri: string;
  readonly state: string;
  readonly code: Promise<string>;
  /** 用户粘贴的整段地址；不是这次登录的抛 login-address-mismatch，登录继续等。 */
  submit(address: string): void;
  close(): void;
}

export async function listenForCallback(): Promise<LoginCallback> {
  const state = randomBytes(32).toString("base64url");
  const code = Promise.withResolvers<string>();
  // 登录可能在开始等待之前就取消了，这时没有人接住错误。
  code.promise.catch(() => undefined);
  let used = false;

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
    sendPage(response, 200, RECEIVED_PAGE);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const redirectUri = `http://${HOST}:${port}${PATH}`;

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
    close() {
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

/** 固定内容，不回显任何参数。地址栏里有一次性授权码，因此不缓存，也不带给别的网站。 */
function sendPage(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    Connection: "close",
  });
  response.end(body);
}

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

const RECEIVED_PAGE = page(
  "已经收到登录结果，请回到 Mcode 查看。这个页面可以关掉了。",
  "Mcode has received the sign-in result. Return to Mcode to continue. You can close this page.",
);
const UNKNOWN_PAGE = page(
  "这个地址不属于正在进行的登录。请回到 Mcode 重新开始。",
  "This address does not belong to a sign-in in progress. Return to Mcode and start again.",
);
