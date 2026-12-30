# 连接器开发指南

[English](connector-plugin-guide.en.md)

连接器让 Mcode 接入一个新产品：把里面的文档同步到资料库，需要时还能收发消息。它和内置的钉钉、飞书用同一种格式，出现在同一个地方（设置 › 连接）。

一个连接器就是一个打包好的 `.mjs` 文件，放在 Mcode 插件里发布。你只要写“怎么和平台说话”，下面这些由 Mcode 负责：保存登录信息、显示二维码和表单、定时同步、解析 Word / Excel / PDF、搜索和回答、断网重试、次数统计。

```text
Mcode ──启动──▶ 你的 connector.mjs ──联网──▶ 你要接的平台
      ◀─一行一个 JSON（标准输入输出）─▶
```

目录：

- [从零写一个](#从零写一个)：跟着做一遍，大约十五分钟，不需要任何账号
- [登录](#登录) · [文档](#文档) · [消息](#消息) · [令牌](#令牌) · [出错](#出错)
- [清单 plugin.json](#清单-pluginjson)
- [能做什么，不能做什么](#能做什么不能做什么)
- [调试](#调试)
- [发布到自己的市场](#发布到自己的市场)
- [协议参考](#协议参考)：不用辅助库时看

想直接看完整的例子，打开 [`connector-plugins/webdav-drive`](../../connector-plugins/webdav-drive)：市场里的 WebDAV 网盘插件，处理了限流、断点续列、重定向和各家服务器的差异。

## 从零写一个

例子是给一个虚构的内部知识库“星河知识库”写连接器。它有四个接口：我是谁、有哪些空间、空间里有哪些页面、一个页面的正文。

需要 Node 24 或更新的版本。

### 1. 准备辅助库

辅助库 `@mcode-dev/connector-sdk` 没有运行时依赖，会和你的代码打包在一起。它还没有发布到 npm，先从源码打一个包：

```sh
git clone --depth 1 https://github.com/MAXHONG/mcode.git
cd mcode/packages/connector-sdk
npm install --no-save --no-package-lock tsup@8 typescript@6 @types/node@24
npm run build
npx pnpm@10 pack --pack-destination ../../..
```

现在 `mcode` 文件夹旁边多了 `mcode-dev-connector-sdk-1.0.0.tgz`。在它旁边建项目：

```sh
cd ../../..
mkdir xinghe-wiki && cd xinghe-wiki
npm init -y
npm install --save-dev ./../mcode-dev-connector-sdk-1.0.0.tgz esbuild typescript @types/node@24
```

### 2. 一个假的平台

有了它，开发时不用连真的平台，也不会因为反复试错把账号锁住。

`mock-wiki.mjs`：

```js
import { createServer } from "node:http";

const pages = Array.from({ length: 5 }, (_, index) => ({
  id: `p${index + 1}`,
  title: `第 ${index + 1} 周周报`,
  folder: index < 3 ? "周报" : "",
  version: `v${index + 1}`,
  updatedAt: Date.UTC(2026, 10, 2 + index * 7),
  markdown: `# 第 ${index + 1} 周周报\n\n星河科技运营部，本周新开门店 ${index} 家。`,
}));
const summary = ({ markdown, ...page }) => page;

createServer((request, response) => {
  const reply = (status, body) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (request.headers.authorization !== "Bearer wiki-token-123") return reply(401, {});
  const url = new URL(request.url, "http://localhost");
  if (url.pathname === "/api/me") return reply(200, { id: "u1", name: "小周", org: "星河科技" });
  if (url.pathname === "/api/spaces") return reply(200, { items: [{ id: "ops", name: "运营部" }] });
  if (url.pathname === "/api/spaces/ops/pages") {
    const offset = Number(url.searchParams.get("offset"));
    const next = offset + 2 < pages.length ? offset + 2 : null;
    return reply(200, { items: pages.slice(offset, offset + 2).map(summary), next });
  }
  const page = pages.find(({ id }) => url.pathname === `/api/pages/${id}`);
  return page ? reply(200, page) : reply(404, {});
}).listen(4000, "127.0.0.1", () => console.log("http://localhost:4000"));
```

### 3. 清单

插件放在 `market/xinghe-wiki/`，里面只有要给用户的东西。源码、假平台和令牌都留在外面。

`market/xinghe-wiki/.zcode-plugin/plugin.json`：

```json
{
  "name": "xinghe-wiki",
  "version": "1.0.0",
  "description": "把星河知识库接入 Mcode。",
  "author": { "name": "星河科技" },
  "license": "MIT",
  "connectors": [
    {
      "id": "wiki",
      "engines": { "connector": "^1.0.0" },
      "main": "dist/connector.mjs",
      "hosts": ["localhost:4000"],
      "descriptor": {
        "title": { "zh-CN": "星河知识库", "en-US": "Xinghe Wiki" },
        "capabilities": { "documents": { "listing": "complete", "changes": "poll" } },
        "identity": "user",
        "approval": {
          "zh-CN": "在知识库的个人设置里生成一个访问令牌就能连接。",
          "en-US": "Create an access token in your wiki profile."
        },
        "limits": {
          "zh-CN": "能完整列出你有权限的页面。看不到别人的私密页面。",
          "en-US": "Every page you can read is listed. Other people's private pages are not."
        },
        "notices": [],
        "grants": [
          {
            "id": "pages.read",
            "title": { "zh-CN": "知识库页面", "en-US": "Wiki pages" },
            "description": {
              "zh-CN": "列出空间里的页面，读取正文。",
              "en-US": "List the pages of your spaces and read them."
            },
            "feature": "documents",
            "required": true
          }
        ],
        "loginHosts": []
      }
    }
  ]
}
```

`descriptor` 里的文字会原样显示给用户，在他决定要不要允许之前。写清楚能做什么、做不到什么。多久检查一次、提问时会不会把检索词发给平台，Mcode 会按清单自动写上，不用你写。

### 4. 连接器

`src/connector.ts`：

```ts
import {
  type ConnectorDocumentCheck,
  type ConnectorDocumentItem,
  ConnectorError,
  type ConnectorText,
  defineConnector,
  request,
} from "@mcode-dev/connector-sdk";

const WIKI = "http://localhost:4000";

defineConnector({
  async signIn({ grants }, prompter, context) {
    let problem: ConnectorText | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { token = "" } = await prompter.form({
        title: { "zh-CN": "连接星河知识库", "en-US": "Connect Xinghe Wiki" },
        description: {
          "zh-CN": "在知识库右上角 › 个人设置 › 访问令牌里生成一个。",
          "en-US": "Create one in the wiki under your profile › Access tokens.",
        },
        problem,
        fields: [
          {
            key: "token",
            title: { "zh-CN": "访问令牌", "en-US": "Access token" },
            secret: true,
            required: true,
          },
        ],
      });
      await prompter.working();
      try {
        const me = await new Wiki(context.fetch, token).get("/api/me", context.signal);
        return {
          identity: { key: text(me.id), name: text(me.name), organization: text(me.org) },
          grants: grants.map((id) => ({ id, state: "granted" })),
          secrets: { token },
          note: null,
        };
      } catch (error) {
        if (!(error instanceof ConnectorError) || error.code !== "signed-out") throw error;
        // 填错了就说明原因，再问一次。
        problem = {
          "zh-CN": "知识库不接受这个令牌，请重新复制一次。",
          "en-US": "The wiki did not accept this token. Copy it again.",
        };
      }
    }
    throw new ConnectorError("login-failed");
  },

  open({ fetch, secrets }) {
    const connect = async () => new Wiki(fetch, text((await secrets.read()).token));
    return {
      documents: {
        async listSources(_cursor, signal) {
          const spaces = await (await connect()).get("/api/spaces", signal);
          const items = array(spaces.items).map((space) => ({
            remoteId: text(space.id),
            kind: "library" as const,
            name: text(space.name),
            url: `${WIKI}/spaces/${text(space.id)}`,
            detail: null,
          }));
          return { items, nextCursor: null };
        },

        async resolveLink(url, signal) {
          const { items } = await this.listSources(null, signal);
          const source = items.find((item) => item.url === url);
          if (!source) throw new ConnectorError("link-unsupported");
          return source;
        },

        // 正常结束表示列完整了。中途失败会抛错，不要自己吞掉。
        async *list({ remoteId }, signal) {
          const wiki = await connect();
          const pages = `/api/spaces/${encodeURIComponent(remoteId)}/pages`;
          let offset: unknown = 0;
          while (typeof offset === "number") {
            const result = await wiki.get(`${pages}?offset=${offset}`, signal, "source-not-found");
            yield array(result.items).map(toItem);
            offset = result.next;
          }
        },

        async verify(documents, signal) {
          const wiki = await connect();
          const checks: ConnectorDocumentCheck[] = [];
          for (const { remoteId } of documents) {
            try {
              await wiki.get(pagePath(remoteId), signal);
              checks.push({ remoteId, state: "present" });
            } catch (error) {
              const code = error instanceof ConnectorError ? error.code : null;
              if (code === "document-removed") checks.push({ remoteId, state: "removed" });
              else if (code === "document-forbidden") checks.push({ remoteId, state: "no-access" });
              else throw error;
            }
          }
          return checks;
        },

        async open({ remoteId }, { knownVersion, signal }) {
          const page = await (await connect()).get(pagePath(remoteId), signal);
          const { version, modifiedAt, title } = toItem(page);
          const facts = { version, modifiedAt, title };
          if (version === knownVersion) return { ...facts, kind: "not-modified" };
          return { ...facts, kind: "text", format: "markdown", text: text(page.markdown) };
        },
      },
    };
  },
});

type Fields = Record<string, unknown>;

class Wiki {
  constructor(
    private readonly fetchImpl: typeof fetch,
    private readonly token: string,
  ) {}

  /** 断网、超时、限流由 request 处理；其余状态码在这里换成 Mcode 的错误码。 */
  async get(
    path: string,
    signal: AbortSignal,
    missing: "document-removed" | "source-not-found" = "document-removed",
  ): Promise<Fields> {
    const { status, body } = await request(this.fetchImpl, `${WIKI}${path}`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal,
    });
    if (status === 401) throw new ConnectorError("signed-out");
    if (status === 403) throw new ConnectorError("document-forbidden");
    if (status === 404) throw new ConnectorError(missing);
    if (status !== 200) throw new ConnectorError("platform-failed", { detail: String(status) });
    try {
      return JSON.parse(new TextDecoder().decode(body)) as Fields;
    } catch {
      throw new ConnectorError("platform-changed");
    }
  }
}

function pagePath(remoteId: string): string {
  return `/api/pages/${encodeURIComponent(remoteId)}`;
}

function toItem(page: Fields): ConnectorDocumentItem {
  if (typeof page.updatedAt !== "number") throw new ConnectorError("platform-changed");
  return {
    remoteId: text(page.id),
    remoteType: "page",
    title: text(page.title),
    url: `${WIKI}/pages/${text(page.id)}`,
    format: "markdown",
    version: text(page.version),
    modifiedAt: page.updatedAt,
    path: text(page.folder),
  };
}

/** 平台返回的内容不可信：用到的字段逐个核对，不对就报“平台接口变了”，不猜。 */
function text(value: unknown): string {
  if (typeof value !== "string") throw new ConnectorError("platform-changed");
  return value;
}

function array(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw new ConnectorError("platform-changed");
  return value as Fields[];
}
```

### 5. 打包并检查

`build.mjs`：

```js
import { build } from "esbuild";

await build({
  entryPoints: ["src/connector.ts"],
  outfile: "market/xinghe-wiki/dist/connector.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
});
```

`account.json`：

```json
{ "token": "wiki-token-123" }
```

先在一个终端里启动假的平台，再在另一个终端里打包、检查：

```sh
node mock-wiki.mjs
```

```sh
node build.mjs
npx mcode-connector-check market/xinghe-wiki --account account.json
```

检查命令扮演 Mcode：用同样的限制启动你的程序，走一遍登录、列目录、核实、打开和退出。应该看到：

```text
✓  plugin.json                 xinghe-wiki 1.0.0  3 ms
星河知识库  会连接 localhost:4000
✓  initialize (sign-in)        102 ms
    prompt/form: 连接星河知识库
      在知识库右上角 › 个人设置 › 访问令牌里生成一个。
✓  signIn                      得到 1/1 项授权  28 ms
✓  shutdown                    7 ms
✓  initialize (account)        82 ms
✓  documents/listSources       1 个，1 页  21 ms
    library  运营部
✓  documents/resolveLink       不认识的链接被拒绝  12 ms
    | documents/resolveLink failed: link-unsupported
✓  documents/resolveLink       library  运营部  13 ms
✓  documents/list              5 篇，5 篇可读，1 页，列完整了  25 ms
    来源：运营部
✓  $/cancel                    1 ms
✓  documents/verify            5/5 篇还在  22 ms
✓  documents/open markdown     markdown，30 字  8 ms
    第 1 周周报
✓  documents/open markdown     markdown，30 字  6 ms
    第 2 周周报
✓  documents/open markdown     markdown，30 字  6 ms
    第 3 周周报
✓  documents/open markdown     markdown，30 字  6 ms
    第 4 周周报
✓  documents/open markdown     markdown，30 字  9 ms
    第 5 周周报
✓  shutdown                    8 ms
✓  关闭标准输入                自己退出了  90 ms

通过 18 步，失败 0 步，提醒 0 条；一共发出约 22 次平台请求。
```

改完代码就重新打包、检查一次。`account.json` 里有令牌，不要提交到仓库，也不要放进 `market/`。

### 6. 装进 Mcode

`market/xinghe-wiki/` 就是完整的插件。在它旁边放一份市场清单，`market/` 就是一个能用的插件市场。

`market/marketplace.json`：

```json
{
  "name": "xinghe-tools",
  "description": "星河科技的 Mcode 插件",
  "plugins": [
    {
      "name": "xinghe-wiki",
      "version": "1.0.0",
      "displayName": "Xinghe Wiki",
      "displayName_i18n": { "zh-CN": "星河知识库", "en-US": "Xinghe Wiki" },
      "description": "把星河知识库接入 Mcode。",
      "category": "productivity",
      "source": "./xinghe-wiki"
    }
  ]
}
```

`displayName` 和 `displayName_i18n` 是插件市场里显示的名字，写成和连接器的 `title` 一样。不写的话，安装前显示的是由 `name` 变来的英文名，用户看不出它是哪个产品。

1. 在 Mcode 里打开插件市场，点右上角的“添加”，选“添加插件市场”，填 `market` 文件夹的完整路径（桌面版也可以点“选择目录”），勾选风险说明后点“添加插件市场”。然后在“个人”里安装“星河知识库”。装了 Mcode 命令行的，也可以用命令：

   ```sh
   mcode plugins marketplace add "$PWD/market"
   mcode plugins install xinghe-wiki@xinghe-tools
   ```

2. 打开 设置 › 连接，在“插件里的连接器”里点“看说明并决定”。装了不等于能运行：用户看过它能做什么、会连接哪里，点“允许”之后才能登录，登录时你的程序才第一次运行。
3. 登录，选空间，等同步完成后在资料库里提问。

Mcode 会复制一份插件，不直接用你的文件夹。改了代码以后重新打包，把 `plugin.json` 和 `marketplace.json` 里的 `version` 都升一下，再在插件市场里点“刷新”，然后点这个插件的“更新”。也可以用命令：

```sh
mcode plugins marketplace update xinghe-tools
mcode plugins update xinghe-wiki@xinghe-tools
```

## 登录

`signIn(request, prompter, context)` 从头到尾只管一次登录，运行在一个临时进程里，结束就退出。重新登录和补授权也走这里，这时 `request.current` 是现有的登录信息，`request.grants` 是这次要申请的授权。

请用户做事都通过 `prompter`，界面由 Mcode 显示：

| 方法                                                          | 用途                                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `form({ title, description, problem?, fields })`              | 填服务器地址、应用密码、访问令牌。`secret: true` 的输入时不显示。上一次填错时把原因写在 `problem`，填过的内容还在，`secret` 的要重新填 |
| `scan({ title, description, url, userCode, expiresAt })`      | 显示二维码和链接，马上返回，由你轮询结果                                                                                               |
| `prepareCallback()` 再 `browser({ title, description, url })` | 浏览器登录（OAuth）。先拿到 `redirectUri` 和 `state`，拼进登录地址                                                                     |
| `confirm({ title, description, action })`                     | 继续之前要用户同意的事，例如地址不加密                                                                                                 |
| `working()`                                                   | 用户这边做完了，正在和平台确认                                                                                                         |

浏览器登录是这样写的：

```ts
const { redirectUri, state } = await prompter.prepareCallback();
const url = new URL("https://login.example.com/oauth/authorize");
url.search = new URLSearchParams({ client_id, redirect_uri: redirectUri, state }).toString();
const { code } = await prompter.browser({ title, description, url: url.href });
```

- 登录页必须是 `https`，域名要写在清单的 `loginHosts` 里，子域名也算。不符合的 Mcode 不打开。
- 登录页在用户的系统浏览器里打开。内置的钉钉、飞书能直接显示在 Mcode 里，插件不能，清单里写 `signInInApp` 算不合格。
- 用户取消或超时时 `context.signal` 会中止，正在进行的请求一起停下。
- 返回的 `identity.key` 是这个人在平台上不变的标识（多个组织的平台要包含组织），用来发现“换了个人登录”。平台不提供时写 `null`。Mcode 只保存它的摘要。
- 登录成了、但有一项授权没成时，把原因写在返回的 `issue` 里；整次都没成就抛错。分几步授权又核对不了是不是同一个人时，加上 `unverified: true`，Mcode 会请用户自己确认。
- 返回的 `secrets` 由 Mcode 加密保存，按顶层的键合并进已有的。令牌只放在这里，不写文件、不写日志。
- 在内网、需要用户自己填地址的产品，地址写 `http://` 时先用 `confirm` 说明不加密。

## 文档

`open(context)` 返回一个会话。它只建立对象，不要在这里联网。一个账号一个进程，第一次用到时启动，闲置五分钟后收回，下次用到再启动，所以内存里的东西随时可能没有；要留下来的写到 `context.directory`。

| 方法                                   | 什么时候调用       | 返回                                                                                 |
| -------------------------------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `listSources(cursor, signal)`          | 用户选要同步什么   | 知识库、空间、文件夹，一页最多 200 个                                                |
| `resolveLink(url, signal)`             | 用户粘贴了一个链接 | 对应的来源。不是你的链接抛 `link-unsupported`                                        |
| `list({ remoteId }, signal)`           | 每次同步           | 一批一批给出来源里的全部文档，只有标题和版本，没有正文                               |
| `verify(documents, signal)`            | 有文档没列到       | 每篇是还在、被删了，还是没有权限了                                                   |
| `open(document, options)`              | 整理、回答、看原文 | 正文                                                                                 |
| `search(terms, limit, signal)`（可选） | 用户提问           | 平台自己搜到的文档 id，按相关度排。清单里要写 `documents.search: true`，否则不会调用 |

最重要的几条：

1. **`list` 正常结束，就是在说“全部列完了”。** Mcode 会去核实没出现的文档，确认删掉了就从资料库移除。所以有任何一页失败，或者只列了一部分，都必须抛错；内容太多、层级太深时抛 `source-incomplete`。先给出的部分会照常登记。一个来源最多登记 5 万篇，超过的部分不登记。
2. **`version` 在列目录和打开时必须是同一个口径**，否则每次打开都会被当成“更新了”，反复下载和整理。用平台给的版本号、etag 或修改时间，不要用下载响应里的值。
3. **`remoteId` 要稳定**，同一篇文档从哪个来源看到都一样，改名或移动后最好也不变。
4. `version` 和 `knownVersion` 相同时返回 `not-modified`，省一次下载。
5. `modifiedAt` 是毫秒。
6. 来源的标识只在这个账号里有意义时（例如每个人都有的“我的文件”），加上 `personal: true`，Mcode 才不会把两个人的当成同一处。
7. 批次大小随意，辅助库会合并或拆成合适的页。隔 20 秒没有新内容时它会自动告诉 Mcode“还在列”。

读不了的文件（例如演示文稿）加上 `unreadable: true`，`format` 写 `"text"` 占位：标题和链接会登记，正文不会来要。`documentFormatOf(文件名)` 能告诉你资料库读不读得了一个文件。

正文有四种给法：

| `kind`         | 用在                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------- |
| `text`         | 平台能直接给 Markdown、HTML 或纯文本。再长也可以，辅助库会改用文件传                         |
| `sheets`       | 在线表格。一张表一项，`rows` 是文字的二维数组；没有读全时 `truncated: true`                  |
| `file`         | Word、Excel、PDF 等文件，由 Mcode 解析。`path` 来自 `downloadFile`，小文件可以直接给 `bytes` |
| `not-modified` | 和已有的版本相同                                                                             |

下载文件：

```ts
const { status, path } = await downloadFile(context, url, {
  headers: { authorization: `Bearer ${token}` },
  signal,
  maxBytes: maxDocumentBytes("pdf"),
});
if (path === null)
  throw new ConnectorError(status === 404 ? "document-removed" : "platform-failed");
return { version, modifiedAt, kind: "file", format: "pdf", path };
```

`request` 和 `downloadFile` 替你处理了：

- 超时、断网、下载卡住不动，抛 `offline`；
- 429，以及带 `Retry-After` 的 503，抛 `rate-limited` 并带上重试时间；
- 内容超过上限就停下，抛 `document-too-large`，不会占满内存或硬盘；
- 默认只跟随同一个网站的重定向。用 `allowRedirect` 允许跳到别的网站时，令牌和自定义的请求头不会带过去；`https` 任何时候都不会降到 `http`。

直接用 `context.fetch` 也可以。不要用全局的 `fetch`：账号断开时它不会停，发出的请求也不会计入用户看到的本月次数。

## 消息

需要收发消息时，在清单的 `descriptor` 里声明 `messages`，给收消息和发消息各写一项授权：

```json
"capabilities": {
  "documents": { "listing": "complete", "changes": "poll" },
  "messages": {
    "receive": "poll",
    "pollSeconds": { "active": 60, "idle": 600 },
    "send": {
      "notice": {
        "zh-CN": "以你本人的名义发出，发出后不能从 Mcode 撤回。",
        "en-US": "Sent in your own name. It cannot be recalled from Mcode."
      }
    }
  }
},
"grants": [
  {
    "id": "pages.read",
    "title": { "zh-CN": "知识库页面", "en-US": "Wiki pages" },
    "description": {
      "zh-CN": "列出空间里的页面，读取正文。",
      "en-US": "List the pages of your spaces and read them."
    },
    "feature": "documents",
    "required": true
  },
  {
    "id": "comments.read",
    "title": { "zh-CN": "读取评论", "en-US": "Read comments" },
    "description": {
      "zh-CN": "读取你参与的讨论，放进收件箱。",
      "en-US": "Read the discussions you take part in and show them in your inbox."
    },
    "feature": "messages",
    "required": false
  },
  {
    "id": "comments.write",
    "title": { "zh-CN": "回复评论", "en-US": "Reply to comments" },
    "description": {
      "zh-CN": "以你本人的名义回复，每次发送前都会请你确认，除非你为某个会话设置了自动回复。",
      "en-US": "Reply in your own name. You confirm every message first, unless you set up auto-replies for a conversation."
    },
    "feature": "send",
    "required": false
  }
]
```

| 字段          | 取值                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `receive`     | `"poll"`：Mcode 定时来取。`"push"`：你还实现了 `watch`，有新消息时马上提醒，定时的也照常                                                         |
| `pollSeconds` | 隔多少**秒**取一次。`active` 是用户正在看收件箱时，10 到 3600；`idle` 是平时，60 到 86400，不能比 `active` 短。两个都要写                        |
| `send`        | 能发送时写 `{ "notice": { "zh-CN": …, "en-US": … } }`，这段话显示在每次发送前的确认里，说明以谁的身份发、能不能撤回。只收不发写 `null`，不能省略 |

再在会话里提供 `messages`，方法和逐条说明见辅助库的 `ConnectorMessages`；清单每个字段的类型见 `ConnectorManifest`。规则比文档更严：

- 发送前 Mcode 会请用户本人确认，然后才调用 `send`；用户为某个会话设置了自动回复的，只在开启时确认一次。连接器不能自己发消息。
- **不确定有没有发出去时返回 `{ state: "unknown" }`，绝不自己重发。** 确定没有发出时才抛错，并且只有这些错误码算数：`message-refused`、`signed-out`、`permission-missing`、`blocked-by-admin`、`rate-limited`、`quota-exceeded`、`credential-unavailable`、`not-found`、`invalid-request`。抛 `offline`、`platform-failed` 或别的，都会当作不确定。
- `poll` 正常结束表示这段时间读完整了。个别会话读不到时放进 `gaps` 并说明原因，不能当作没有消息。平台说没有搜全时，先交出找到的，再抛 `platform-failed`，`detail` 写 `incomplete-search`。
- 群消息真的单独 @ 了本人时写 `mentionedDirectly: true`，@所有人、引用和回复都不算。固定自动回复只认它。
- `watch` 是可选的实时提醒：有新消息时调用 `onActivity()`，Mcode 随后用 `poll` 来取。它一直运行，直到 `signal` 中止。
- 检查命令只读消息，不会试 `send`。写了 `receive: "push"` 时会看 `watch` 是不是一直运行着。

## 令牌

`context.secrets.read()` 读出保存的登录信息。访问令牌过期、要换新的时，必须用 `update`：

```ts
const { access } = await context.secrets.update(async (current) => {
  // 可能刚刚被另一个窗口换过了，先看看还能不能用。
  if (Number(current.expiresAt) > Date.now() + 60_000) return current;
  const next = await refresh(String(current.refreshToken), context.signal);
  return { ...current, ...next };
});
```

用户可能同时开着几个 Mcode。很多平台的刷新令牌只能用一次，两边一起换，后换的那个就失效了，用户得重新登录。`update` 保证同一时间只有一处在换，并且先存好、再继续。

- 里面的请求用 `context.signal`，不要用单次调用的 `signal`。用户中途取消时，平台可能已经换发了新令牌。
- 60 秒内要完成，超时会放弃这次修改。
- 已经换不出来时抛 `signed-out`，Mcode 会请用户重新登录。

## 出错

只抛 `ConnectorError`。它的错误码决定 Mcode 怎么处理、对用户怎么说。别的异常、不认识的错误码、程序自己退出、没有反应、返回的内容不合格，都会对用户说成“连接器自己出错了，不是平台的问题”。

| 错误码                                                           | 什么时候用                                   | Mcode 怎么做                       |
| ---------------------------------------------------------------- | -------------------------------------------- | ---------------------------------- |
| `signed-out`                                                     | 令牌失效，换不出新的                         | 停止同步，请用户重新登录           |
| `rate-limited`                                                   | 请求太快。知道什么时候能再试时带上 `retryAt` | 等到那时再试                       |
| `quota-exceeded`                                                 | 这个月的次数用完了                           | 同上                               |
| `offline`                                                        | 连不上、超时                                 | 自动重试                           |
| `platform-failed`                                                | 平台自己出错                                 | 自动重试                           |
| `platform-changed`                                               | 返回的内容看不懂                             | 说明平台接口变了，等你更新插件     |
| `permission-missing`、`blocked-by-admin`                         | 缺一项授权；管理员没有开通                   | 告诉用户去哪里解决                 |
| `source-not-found`                                               | 整个来源不在了                               | 逐篇核实里面的文档                 |
| `source-incomplete`                                              | 内容太多、层级太深，只列了一部分             | 说明没有列全，不会当作少了文档     |
| `link-unsupported`                                               | 不是你的链接                                 | 告诉用户这个链接用不了             |
| `document-forbidden`、`document-restricted`                      | 没有权限；禁止复制或下载                     | 不再读它，标明原因                 |
| `document-removed`、`document-unsupported`、`document-too-large` | 被删了；读不了的类型；太大                   | 同上                               |
| `login-denied`、`login-expired`、`login-failed`                  | 用户拒绝；二维码过期；其他登录失败           | 结束这次登录并说明原因             |
| `message-refused`                                                | 平台拒绝这条消息，`detail` 写原因（见下）    | 告诉用户没有发出                   |
| `internal`                                                       | 你自己的程序出错                             | 说明连接器自己出错了，之后自动重试 |

```ts
throw new ConnectorError("rate-limited", {
  retryAt: Date.now() + 60_000, // 毫秒时间戳
  detail: "daily-quota", // 短码，会显示给用户，也会写进日志
  traceId: response.headers.get("x-request-id") ?? undefined, // 平台的追踪号，方便找平台客服
});
```

`detail` 只能是字母、数字和 `_ . : / -`，最长 100 个字符，别的会被丢掉。不要把平台返回的原文、标题或人名放进去。`message-refused` 的 `detail` 只能是 `blocked-content`、`unsupported-content`、`too-long`、`not-allowed`、`needs-app`、`recipient-unavailable`、`conversation-gone`、`quote-gone`。

`permission-missing` 的 `detail` 写缺的那一项授权在清单 `grants` 里的 `id`，例如 `pages.read`，Mcode 才能在文档旁边给出授权按钮，补上以后自动再读。写平台自己的权限名没有用，会当作不知道缺哪一项。原来授权过、后来被收回的，先用 `context.reportGrants` 报告它是 `missing`，再抛错。要管理员开通、用户自己补不了的，用 `blocked-by-admin`。

## 清单 plugin.json

放在 `.zcode-plugin/plugin.json`。`connectors` 是数组，一个插件最多 8 个连接器。

| 字段                | 内容                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `id`                | 小写字母、数字和 `. _ -`，最多 64 个字符。发布后不要改，它是账号的一部分                            |
| `engines.connector` | 协议版本，写 `"^1.0.0"`                                                                             |
| `main`              | 插件目录里的一个 `.mjs`，全部依赖都打包在里面                                                       |
| `hosts`             | 会连接的域名，例如 `api.example.com`、`*.example.com`。由用户填地址的写 `"*"`。只给用户看，不会拦截 |
| `descriptor`        | 显示给用户的说明，见下                                                                              |

`descriptor`：

| 字段                     | 内容                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                  | 产品名                                                                                                                                                                                                                      |
| `capabilities.documents` | 不同步文档时不写。`listing`：`complete` 能列全，`search` 只能靠搜索；`changes`：目前都写 `poll`，平台能通知变化时写 `push`；实现了 `search` 方法时加 `search: true`，Mcode 会告诉用户检索词要发给平台，不支持就不要写这一项 |
| `capabilities.messages`  | 不收消息时不写。`receive`、`pollSeconds`、`send` 三项都要写，取值和完整例子见[消息](#消息)                                                                                                                                  |
| `identity`               | `user` 用户本人；`bot` 机器人；`app` 企业应用                                                                                                                                                                               |
| `approval`               | 要谁批准                                                                                                                                                                                                                    |
| `limits`                 | 次数、范围上的限制                                                                                                                                                                                                          |
| `notices`                | 其他要提前说的，最多 10 条                                                                                                                                                                                                  |
| `grants`                 | 授权项，至少 1 项。`feature` 是 `documents`、`messages` 或 `send`，每种声明了的能力都要有对应的授权                                                                                                                         |
| `loginHosts`             | 登录页的域名。用表单登录的写 `[]`                                                                                                                                                                                           |
| `syncIntervalMinutes`    | 隔多少分钟检查一次变化，5 到 1440，默认 60。用户在允许之前就会看到                                                                                                                                                          |

给用户看的文字都要写 `zh-CN` 和 `en-US`。标题最长 60 个字，说明最长 300 个字。多写了不认识的字段算不合格，检查命令会指出是哪一个。

## 能做什么，不能做什么

插件能同步文档、收消息、以用户的名义发消息。**让 AI 修改文档、处理文档里的评论，插件还不支持**，用户在允许和登录之前都会看到“只能读取”。

连接器是用户电脑上的程序，Mcode 用 Node 的权限参数限制它：

| 不能                                                        | 能                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| 读自己的插件目录和私有目录以外的文件                        | 读写私有目录 `context.directory`                               |
| 写私有目录以外的任何地方，包括插件目录                      | 用 Node 自带的模块：`node:crypto`、`node:http`、`node:zlib` 等 |
| 启动别的程序、开子进程或 Worker 线程                        | **联网，不受限制**                                             |
| 加载 `.node` 原生模块，使用 `node:sqlite`、WASI             |                                                                |
| 给别的进程发信号                                            |                                                                |
| 一共占用超过 768 MB 的内存，其中 JavaScript 的堆最多 256 MB |                                                                |
| 看到用户的环境变量，只有语言、临时目录、代理和证书          |                                                                |

**联网是不受限制的。** `hosts` 只是写给用户看的说明，Mcode 没有办法保证程序只连接这些地方，也拦不住它连接用户电脑上的其他服务，确认页也会这样告诉用户。所以用户决定信不信任的是你，不是这份清单。请写清楚作者和主页，公开源代码。

另外：

- 用户在设置里配置的代理和证书会自动生效，`fetch` 和 `node:http` 都不用另外处理。用户改了代理，下次启动连接器时生效。
- 登录成功后私有目录会改名，不要在文件里记绝对路径。退出登录后它会被删掉。
- 私有目录没有加密，令牌不要写进去。
- 5 分钟内出错 3 次（自己退出、没有反应、占用内存太多），或者连续 3 次返回不合格的内容，Mcode 会停用它 30 分钟，并告诉用户原因。
- 用户停用、更新或卸载插件时，Mcode 先发 `shutdown`，1.5 秒后强制结束；退出 Mcode 时只等 0.2 秒。更新时正在打开的文档会用新版本重新打开，登录到一半的要用户重新开始。

## 调试

```sh
npx mcode-connector-check market/xinghe-wiki --account account.json
```

| 选项                   | 作用                                             |
| ---------------------- | ------------------------------------------------ |
| `--account <文件>`     | 登录表单的内容：`{"字段的 key": "内容"}`         |
| `--set <键=值>`        | 补充或覆盖一个字段，可以写多次。密码请写在文件里 |
| `--yes`                | 登录中要用户同意的事都同意                       |
| `--connector <id>`     | 插件里有几个连接器时选一个                       |
| `--source <名称或 id>` | 列哪个来源，默认第一个                           |
| `--link <网址>`        | 试一个用户会粘贴的链接，并列出它                 |
| `--open <数量>`        | 最多打开几篇，默认 5                             |
| `--revoke`             | 最后试一次撤销授权                               |

- 有一步失败就返回非零退出码，可以放进自动检查。
- 清单里写了搜索或收消息、程序却没有实现，算失败；实现了却没有写，会提醒你，因为 Mcode 不会调用它。
- 失败时会指出是哪个字段，例如 `documents/list.items[3].modifiedAt: 缺少这个字段`。
- 正文不会显示，密码和令牌会遮成 `***`。它们出现在日志或错误里时，检查不通过。
- 扫码和浏览器登录也能用：链接会显示出来，在这台电脑上打开就行。
- 令牌只放在内存里。检查时用的私有目录在临时文件夹里，结束后删掉。

看自己打印的内容：`console.log`、`console.error` 都会显示在检查命令里，前面带 `|`。正式运行时 Mcode 只记有几行，不记内容。需要在用户那里留下线索时用 `context.logger`：

```ts
context.logger.info("list-finished", { documents: 128, elapsedMs: 950 });
```

事件名和值只能是小写字母、数字和短横线，数字和布尔值随意；每分钟最多 60 条。写不进标题、人名和网址，用户可以放心把日志发给你。

标准输出归协议使用。辅助库已经把 `console.log` 转到标准错误，不用担心。

## 发布到自己的市场

市场就是一份 `marketplace.json`，用户在 Mcode 里添加它的地址。

**GitHub 仓库**最省事：把上面的 `market/` 做成一个公开的仓库，`marketplace.json` 在仓库的根目录，插件用相对路径。打包好的 `dist/connector.mjs` 也要提交，因为安装时不会替你构建。用户添加 `你的用户名/仓库名`。

**自己的网站**：把插件目录打成 zip，写上地址和 SHA-256。用户添加 `marketplace.json` 的网址。

```json
{
  "name": "xinghe-tools",
  "plugins": [
    {
      "name": "xinghe-wiki",
      "version": "1.0.0",
      "displayName": "Xinghe Wiki",
      "displayName_i18n": { "zh-CN": "星河知识库", "en-US": "Xinghe Wiki" },
      "description": "把星河知识库接入 Mcode。",
      "source": {
        "source": "url",
        "type": "zip",
        "url": "https://tools.example.com/xinghe-wiki-1.0.0.zip",
        "sha256": "这个 zip 的 SHA-256，64 个十六进制字符"
      }
    }
  ]
}
```

zip 的最外层就是插件目录里的内容（`.zcode-plugin`、`dist`）。插件包必须用 `https`。

更新时：

- 必须升 `version`，`marketplace.json` 和 `plugin.json` 里都要改。用户在插件市场里更新。
- 多要了授权、多了会连接的地方、新加了平台搜索（`documents.search`）、换了作者或市场地址、版本没变而内容变了、换回旧版本，都要用户重新允许才能继续用。Mcode 会告诉用户变了什么。别的更新不打扰用户。
- 连接器的 `id`、插件的 `name` 和市场的 `name` 发布后都不要改。它们合起来就是连接器的完整 id，改了，用户已经登录的账号就找不到它了。

想放进 Mcode 默认的市场，请[提 PR](https://github.com/MAXHONG/mcode)，把源码放到 `connector-plugins/<名称>`。步骤见[发布连接器插件市场](../plugins/connector-marketplace-publishing.md)。

## 协议参考

用辅助库时不需要看这一节。协议版本是 1：标准输入输出，UTF-8，一行一个 JSON，[JSON-RPC 2.0](https://www.jsonrpc.org/specification)。完整的类型见 [`contract.ts`](../../packages/shared/src/connector-protocol/contract.ts)，可以单独复制走。

```text
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"connectorId":"xinghe-wiki@xinghe-tools/wiki","appVersion":"4.4.1","mode":"account","directory":"/…/私有目录"}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}
→ {"jsonrpc":"2.0","id":2,"method":"documents/list","params":{"source":{"remoteId":"ops"},"cursor":null}}
← {"jsonrpc":"2.0","id":"a1","method":"secrets/read","params":{}}
→ {"jsonrpc":"2.0","id":"a1","result":{"secrets":{"token":"…"}}}
← {"jsonrpc":"2.0","id":2,"result":{"items":[…],"complete":true}}
→ {"jsonrpc":"2.0","id":3,"method":"documents/open","params":{…}}
← {"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"request failed","data":{"code":"document-removed"}}}
```

Mcode 调连接器（时限到了会发 `$/cancel` 并放弃）：

| 方法                                   | 参数                                                        | 结果                                       | 时限   |
| -------------------------------------- | ----------------------------------------------------------- | ------------------------------------------ | ------ |
| `initialize`                           | `protocolVersion, connectorId, appVersion, mode, directory` | `protocolVersion`                          | 15 秒  |
| `signIn`                               | `grants, current`                                           | `identity, grants, secrets, note`          | 无     |
| `revoke`                               | `{}`                                                        | `revoked`                                  | 2 分钟 |
| `documents/listSources`                | `cursor`                                                    | 一页来源                                   | 2 分钟 |
| `documents/resolveLink`                | `url`                                                       | 一个来源                                   | 2 分钟 |
| `documents/list`                       | `source, cursor`                                            | 一页文档                                   | 2 分钟 |
| `documents/verify`                     | `documents`                                                 | `items: [{ remoteId, state }]`             | 2 分钟 |
| `documents/open`                       | `document, knownVersion, purpose`                           | 正文                                       | 5 分钟 |
| `documents/search`                     | `terms, limit`                                              | `remoteIds`                                | 2 分钟 |
| `messages/listConversations`           | `cursor`                                                    | 一页会话                                   | 2 分钟 |
| `messages/poll`                        | `from, to, cursor`                                          | 一页消息，另有 `gaps`                      | 2 分钟 |
| `messages/history`、`messages/refresh` | 见 `contract.ts`                                            | `items`                                    | 2 分钟 |
| `messages/watch`                       | `{}`                                                        | 一直不回应，直到取消；提前回应表示断开了   | 无     |
| `messages/send`                        | `conversationId, replyTo, threadId, text, idempotencyKey`   | `state` 是 `sent`、`accepted` 或 `unknown` | 1 分钟 |
| `messages/confirmSend`                 | `receipt`                                                   | 同上                                       | 2 分钟 |
| `ping`、`shutdown`                     | `{}`                                                        | `{}`                                       | 见下   |

没有实现的方法回应 `-32601`。

连接器调 Mcode：

- 请求：`prompt/scan`、`prompt/prepareCallback`、`prompt/browser`、`prompt/form`、`prompt/confirm`、`prompt/working`（只能在 `signIn` 期间）；`secrets/read`；`secrets/begin` 拿到锁和最新值，`secrets/commit` 存好并放回锁，`secrets/abort` 放弃。
- 通知：`grants/report`、`messages/activity`、`messages/state`、`usage/count`（又发了几次平台请求）、`log`。

规则：

1. **分页**：每页最多 200 项。还有下一页时给 `nextCursor`，列完时给 `complete: true`，必须给一个，也只能给一个。
2. **大小**：一行最多 8 MB，文件最多 100 MB。大的内容写到私有目录，返回相对路径，Mcode 读完就删。
3. **错误**：`error.data` 是 `{ code, detail?, traceId?, retryAt? }`。`message` 不显示也不记录。
4. **取消**：双方都可以发 `{"method":"$/cancel","params":{"id":…}}`。收到后尽快停下，并回应一个错误。
5. **次数**：在回应之前先发 `usage/count`，Mcode 据此判断用户设的上限。
6. **退出**：收到 `shutdown` 后回应并退出，1.5 秒后会被强制结束。标准输入关闭时也要自己退出。每 15 秒一次 `ping`，连续 3 次没有回应会被结束。
7. **校验**：每个字段都会核对，不合格的整条丢弃，算连接器自己出错；连续 3 次就停下。标准输出里出现不是 JSON 的内容也算。
