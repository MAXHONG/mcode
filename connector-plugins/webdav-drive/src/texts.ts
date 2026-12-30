import type { ConnectorFormField, ConnectorText } from "@mcode-dev/connector-sdk";

/** 登录时显示的全部文字。 */

export const FORM_TITLE: ConnectorText = {
  "zh-CN": "连接 WebDAV 网盘",
  "en-US": "Connect a WebDAV drive",
};

export const FORM_HELP: ConnectorText = {
  "zh-CN":
    "请用应用密码，不要用登录密码。坚果云：网页右上角“账户信息”›“安全选项”›“第三方应用管理”里添加应用，服务器地址填 https://dav.jianguoyun.com/dav/。Nextcloud：“设置”›“安全”›“设备与会话”里创建应用密码，服务器地址填网站首页就行。",
  "en-US":
    "Use an app password, not your sign-in password. Nutstore: on the website open Account Info › Security › Third-party apps, add an app, and use https://dav.jianguoyun.com/dav/ as the server address. Nextcloud: create one under Settings › Security › Devices & sessions; your site's home page works as the server address.",
};

export const FIELDS = {
  server: {
    key: "server",
    title: { "zh-CN": "服务器地址", "en-US": "Server address" },
    secret: false,
    required: true,
  },
  username: {
    key: "username",
    title: { "zh-CN": "用户名", "en-US": "User name" },
    secret: false,
    required: true,
  },
  password: {
    key: "password",
    title: { "zh-CN": "应用密码", "en-US": "App password" },
    secret: true,
    required: true,
  },
} as const satisfies Record<string, ConnectorFormField>;

export const PLAIN_HTTP = {
  title: { "zh-CN": "这个地址不加密", "en-US": "This address is not encrypted" },
  description: (host: string): ConnectorText => ({
    "zh-CN": `${host} 用的是 http，密码和文件内容会明文传输，同一个网络里的人可能看到。只在可信的内网里继续；能用 https 的话，请取消后改填 https 地址。`,
    "en-US": `${host} uses http. Your password and files travel unencrypted, and people on the same network may be able to read them. Continue only on a network you trust. If the server supports https, cancel and enter its https address.`,
  }),
  action: { "zh-CN": "我知道风险，继续", "en-US": "Continue without encryption" },
};

/** 重新登录时只问密码。 */
export function signInAgain(host: string, username: string): ConnectorText {
  return {
    "zh-CN": `填写 ${username} 在 ${host} 上的应用密码。原来的密码可能已经被删除或更换。`,
    "en-US": `Enter the app password of ${username} on ${host}. The previous one may have been deleted or replaced.`,
  };
}

/** 上一次填的内容哪里不对，显示在表单上方。 */
export const PROBLEMS = {
  badAddress: (): ConnectorText => ({
    "zh-CN": "服务器地址看不懂。请填 https:// 开头的地址，不要把用户名和密码写在地址里。",
    "en-US":
      "The server address is not valid. Enter an address that starts with https:// and does not contain a user name or password.",
  }),
  wrongPassword: (host: string): ConnectorText => ({
    "zh-CN": `${host} 不接受这个用户名和密码。请确认用的是应用密码，不是登录密码。`,
    "en-US": `${host} did not accept this user name and password. Make sure you use an app password, not your sign-in password.`,
  }),
  otherSignIn: (host: string): ConnectorText => ({
    "zh-CN": `${host} 不支持用户名加密码的登录方式，暂时没有办法连接。请问管理员能不能开启。`,
    "en-US": `${host} does not allow signing in with a user name and password, so it cannot be connected. Ask its administrator whether this can be turned on.`,
  }),
  notWebDav: (host: string): ConnectorText => ({
    "zh-CN": `${host} 能打开，但这个地址不是 WebDAV。请在网盘的设置或帮助里找到 WebDAV 地址，完整填进来。`,
    "en-US": `${host} answered, but this is not a WebDAV address. Find the WebDAV address in your drive's settings or help and enter it in full.`,
  }),
  redirected: (target: string): ConnectorText => ({
    "zh-CN": `服务器要求改用 ${target}。密码只会发给你填写的地址，所以没有自动转过去。确认没有问题的话，请改填这个地址。`,
    "en-US": `The server redirects to ${target}. Your password is only sent to the address you enter, so the redirect was not followed. If it looks right, enter that address instead.`,
  }),
  unreachable: (host: string): ConnectorText => ({
    "zh-CN": `连不上 ${host}。请检查地址和网络；公司内网的地址要先连上内网。`,
    "en-US": `${host} cannot be reached. Check the address and your network. An internal address needs your company network or VPN.`,
  }),
  serverError: (host: string): ConnectorText => ({
    "zh-CN": `${host} 出错了，没有给出结果。请过一会儿再试。`,
    "en-US": `${host} reported an error. Please try again later.`,
  }),
  notHttps: (host: string): ConnectorText => ({
    "zh-CN": `${host} 没有用 https 加密。它在可信的内网里的话，请改填 http://${host} 开头的地址；不在的话，请向管理员要 https 地址。`,
    "en-US": `${host} does not use https. If it is on a network you trust, enter an address that starts with http://${host}. Otherwise ask its administrator for an https address.`,
  }),
  badCertificate: (host: string): ConnectorText => ({
    "zh-CN": `${host} 的安全证书不受信任或已经过期，没有把密码发过去。请联系管理员，或在 Mcode 的网络设置里添加公司的证书。`,
    "en-US": `The security certificate of ${host} is not trusted or has expired, so the password was not sent. Contact its administrator, or add your company's certificate in Mcode's network settings.`,
  }),
} as const;
