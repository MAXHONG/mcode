# Connector developer guide

[中文](connector-plugin-guide.md)

A connector adds a new product to Mcode: it syncs that product's documents to the library and, if you want, receives and sends messages. It has the same shape as the built-in DingTalk and Feishu connectors and shows up in the same place (Settings › Connections).

A connector is one bundled `.mjs` file, published inside an Mcode plugin. You only write how to talk to the platform. Mcode takes care of the rest: storing the sign-in, showing QR codes and forms, scheduled syncs, parsing Word / Excel / PDF, search and answers, retries after a network failure, and usage counts.

```text
Mcode ──starts──▶ your connector.mjs ──network──▶ the platform
      ◀─one JSON per line (stdin / stdout)─▶
```

Contents:

- [Write one from scratch](#write-one-from-scratch): about fifteen minutes, no account needed
- [Sign-in](#sign-in) · [Documents](#documents) · [Messages](#messages) · [Tokens](#tokens) · [Errors](#errors)
- [The plugin.json manifest](#the-pluginjson-manifest)
- [What it can and cannot do](#what-it-can-and-cannot-do)
- [Debugging](#debugging)
- [Publish to your own marketplace](#publish-to-your-own-marketplace)
- [Protocol reference](#protocol-reference): only if you do not use the helper library

For a complete example, open [`connector-plugins/webdav-drive`](../../connector-plugins/webdav-drive), the WebDAV plugin in the marketplace. It handles rate limits, resuming a listing, redirects and the differences between servers.

## Write one from scratch

The example connects a made-up internal wiki called Xinghe Wiki. It has four endpoints: who am I, which spaces are there, which pages are in a space, and the text of one page.

You need Node 24 or later.

### 1. Get the helper library

The helper library `@mcode-dev/connector-sdk` has no runtime dependencies and is bundled with your code. It is not on npm yet, so pack it from source first:

```sh
git clone --depth 1 https://github.com/MAXHONG/mcode.git
cd mcode/packages/connector-sdk
npm install --no-save --no-package-lock tsup@8 typescript@6 @types/node@24
npm run build
npx pnpm@10 pack --pack-destination ../../..
```

You now have `mcode-dev-connector-sdk-1.0.0.tgz` next to the `mcode` folder. Create the project beside it:

```sh
cd ../../..
mkdir xinghe-wiki && cd xinghe-wiki
npm init -y
npm install --save-dev ./../mcode-dev-connector-sdk-1.0.0.tgz esbuild typescript @types/node@24
```

### 2. A fake platform

With it you can develop without the real platform, and you will not lock an account by trying again and again.

`mock-wiki.mjs`:

```js
import { createServer } from "node:http";

const pages = Array.from({ length: 5 }, (_, index) => ({
  id: `p${index + 1}`,
  title: `Weekly report ${index + 1}`,
  folder: index < 3 ? "Weekly" : "",
  version: `v${index + 1}`,
  updatedAt: Date.UTC(2026, 10, 2 + index * 7),
  markdown: `# Weekly report ${index + 1}\n\nXinghe Tech opened ${index} new shops this week.`,
}));
const summary = ({ markdown, ...page }) => page;

createServer((request, response) => {
  const reply = (status, body) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (request.headers.authorization !== "Bearer wiki-token-123") return reply(401, {});
  const url = new URL(request.url, "http://localhost");
  if (url.pathname === "/api/me") return reply(200, { id: "u1", name: "Zhou", org: "Xinghe Tech" });
  if (url.pathname === "/api/spaces")
    return reply(200, { items: [{ id: "ops", name: "Operations" }] });
  if (url.pathname === "/api/spaces/ops/pages") {
    const offset = Number(url.searchParams.get("offset"));
    const next = offset + 2 < pages.length ? offset + 2 : null;
    return reply(200, { items: pages.slice(offset, offset + 2).map(summary), next });
  }
  const page = pages.find(({ id }) => url.pathname === `/api/pages/${id}`);
  return page ? reply(200, page) : reply(404, {});
}).listen(4000, "127.0.0.1", () => console.log("http://localhost:4000"));
```

### 3. The manifest

The plugin lives in `market/xinghe-wiki/`, which holds only what users should get. Source code, the fake platform and tokens stay outside.

`market/xinghe-wiki/.zcode-plugin/plugin.json`:

```json
{
  "name": "xinghe-wiki",
  "version": "1.0.0",
  "description": "Connect Xinghe Wiki to Mcode.",
  "author": { "name": "Xinghe Tech" },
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

Users see the text in `descriptor` word for word, before they decide whether to allow the connector. Say what it does and what it cannot do. Mcode adds how often it checks for changes, and whether search terms are sent to the platform, from the manifest, so you do not have to.

### 4. The connector

`src/connector.ts`:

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
        // Say what was wrong and ask again.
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

        // Ending normally means the listing is complete. Failures must throw, never swallow them.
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

  /** request handles network failures, timeouts and rate limits. Other statuses become Mcode error codes here. */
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

/** Do not trust what the platform returns: check every field you use and report a change instead of guessing. */
function text(value: unknown): string {
  if (typeof value !== "string") throw new ConnectorError("platform-changed");
  return value;
}

function array(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw new ConnectorError("platform-changed");
  return value as Fields[];
}
```

### 5. Bundle and check

`build.mjs`:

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

`account.json`:

```json
{ "token": "wiki-token-123" }
```

Start the fake platform in one terminal, then bundle and check in another:

```sh
node mock-wiki.mjs
```

```sh
node build.mjs
npx mcode-connector-check market/xinghe-wiki --account account.json
```

The check command plays the part of Mcode. It starts your program with the same limits, then signs in, lists, verifies, opens documents and shuts down. You should see:

```text
✓  plugin.json                 xinghe-wiki 1.0.0  3 ms
Xinghe Wiki  connects to localhost:4000
✓  initialize (sign-in)        57 ms
    prompt/form: Connect Xinghe Wiki
      Create one in the wiki under your profile › Access tokens.
✓  signIn                      1/1 grants  23 ms
✓  shutdown                    8 ms
✓  initialize (account)        61 ms
✓  documents/listSources       1 on 1 page(s)  17 ms
    library  Operations
✓  documents/resolveLink       an unknown link is refused  4 ms
    | documents/resolveLink failed: link-unsupported
✓  documents/resolveLink       library  Operations  3 ms
✓  documents/list              5 documents, 5 readable, 1 page(s), complete  10 ms
    source: Operations
✓  $/cancel                    1 ms
✓  documents/verify            5/5 present  11 ms
✓  documents/open markdown     markdown, 60 characters  6 ms
    Weekly report 1
✓  documents/open markdown     markdown, 60 characters  5 ms
    Weekly report 2
✓  documents/open markdown     markdown, 60 characters  5 ms
    Weekly report 3
✓  documents/open markdown     markdown, 60 characters  4 ms
    Weekly report 4
✓  documents/open markdown     markdown, 60 characters  5 ms
    Weekly report 5
✓  shutdown                    6 ms
✓  close stdin                 it exited by itself  65 ms

18 passed, 0 failed, 0 warnings; about 22 platform requests.
```

Bundle and check again after every change. `account.json` holds a token: do not commit it, and keep it out of `market/`.

### 6. Install it in Mcode

`market/xinghe-wiki/` is the finished plugin. Put a marketplace list next to it and `market/` is a working marketplace.

`market/marketplace.json`:

```json
{
  "name": "xinghe-tools",
  "description": "Mcode plugins by Xinghe Tech",
  "plugins": [
    {
      "name": "xinghe-wiki",
      "version": "1.0.0",
      "displayName": "Xinghe Wiki",
      "displayName_i18n": { "zh-CN": "星河知识库", "en-US": "Xinghe Wiki" },
      "description": "Connect Xinghe Wiki to Mcode.",
      "category": "productivity",
      "source": "./xinghe-wiki"
    }
  ]
}
```

`displayName` and `displayName_i18n` are the names shown in the plugin marketplace. Use the same ones as in the connector's `title`. Without them, users see a name made from `name` before they install, and may not recognize the product.

1. Open the plugin marketplace in Mcode, click “Add” at the top right and choose “Add plugin marketplace”. Enter the full path of the `market` folder (the desktop app also has “Choose directory”), tick the statement about the risks and click “Add marketplace”. Then install “Xinghe Wiki” under “Personal”. If you have the Mcode command line, this does the same:

   ```sh
   mcode plugins marketplace add "$PWD/market"
   mcode plugins install xinghe-wiki@xinghe-tools
   ```

2. Open Settings › Connections and click “Review” under “Connectors from plugins”. Installing is not permission to run: users first see what the connector does and where it connects. Only after they click “Allow” can they sign in, and signing in is the first time your program runs.
3. Sign in, pick a space, wait for the sync, then ask a question in the library.

Mcode makes its own copy of the plugin and does not run from your folder. After a change, bundle again, raise `version` in both `plugin.json` and `marketplace.json`. Then click “Refresh” in the plugin marketplace and “Update” on the plugin, or run:

```sh
mcode plugins marketplace update xinghe-tools
mcode plugins update xinghe-wiki@xinghe-tools
```

## Sign-in

`signIn(request, prompter, context)` covers one sign-in from start to end. It runs in a temporary process that exits afterwards. Signing in again and adding grants go through it too. In that case `request.current` holds the existing secrets, and `request.grants` lists what to ask for this time.

Ask the user for anything through `prompter`. Mcode draws the screens:

| Method                                                           | What it is for                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `form({ title, description, problem?, fields })`                 | Server address, app password, access token. Fields with `secret: true` are hidden while typing. When the last answer was wrong, say why in `problem`; what was typed stays, except the `secret` fields |
| `scan({ title, description, url, userCode, expiresAt })`         | Shows a QR code and a link and returns at once. You poll for the result                                                                                                                                |
| `prepareCallback()`, then `browser({ title, description, url })` | Browser sign-in (OAuth). Get `redirectUri` and `state` first and put them in the sign-in address                                                                                                       |
| `confirm({ title, description, action })`                        | Something the user must agree to before you go on, such as an unencrypted address                                                                                                                      |
| `working()`                                                      | The user is done and you are checking with the platform                                                                                                                                                |

A browser sign-in looks like this:

```ts
const { redirectUri, state } = await prompter.prepareCallback();
const url = new URL("https://login.example.com/oauth/authorize");
url.search = new URLSearchParams({ client_id, redirect_uri: redirectUri, state }).toString();
const { code } = await prompter.browser({ title, description, url: url.href });
```

- The sign-in page must use `https`, and its domain must be in `loginHosts` in the manifest. Subdomains are included. Mcode does not open anything else.
- The sign-in page opens in the user's own browser. The built-in DingTalk and Feishu connectors can show it inside Mcode, plugins cannot: a manifest with `signInInApp` is invalid.
- When the user cancels or the sign-in times out, `context.signal` aborts and running requests stop with it.
- `identity.key` is an id for this person that never changes on the platform (include the organization if one person can be in several). It is used to notice that somebody else signed in. Return `null` if the platform has no such id. Mcode only stores a digest of it.
- If the sign-in worked but one of the grants did not, put the reason in `issue`. If nothing worked, throw. If you authorize in several steps and cannot check that it was the same person each time, add `unverified: true` and Mcode asks the user to confirm.
- Mcode encrypts the `secrets` you return and merges them into the existing ones by top-level key. Tokens belong only here, never in files or logs.
- For products where users enter their own server address: if the address starts with `http://`, use `confirm` first to say that the connection is not encrypted.

## Documents

`open(context)` returns a session. Only create objects here, do not go online. Each account has one process. It starts when first needed, is stopped after five idle minutes and starts again when needed. Anything in memory can disappear at any time. What you want to keep goes to `context.directory`.

| Method                                    | When                                         | Returns                                                                                                              |
| ----------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `listSources(cursor, signal)`             | The user picks what to sync                  | Wikis, spaces and folders, up to 200 per page                                                                        |
| `resolveLink(url, signal)`                | The user pasted a link                       | The matching source. Throw `link-unsupported` if the link is not yours                                               |
| `list({ remoteId }, signal)`              | Every sync                                   | All documents of a source, batch by batch: title and version, no content                                             |
| `verify(documents, signal)`               | Some documents did not appear in the listing | For each: still there, deleted, or no longer accessible                                                              |
| `open(document, options)`                 | Processing, answering, viewing the original  | The content                                                                                                          |
| `search(terms, limit, signal)` (optional) | The user asks a question                     | Ids of the documents the platform found, best match first. Only called if the manifest says `documents.search: true` |

The most important rules:

1. **When `list` ends normally, you are saying “this is everything”.** Mcode then checks the documents that did not appear and removes the ones that are gone. So if any page fails, or you only listed part of it, you must throw; use `source-incomplete` when there is too much or it is nested too deeply. Everything you yielded before is still registered. At most 50,000 documents are registered per source.
2. **`version` must mean the same thing when listing and when opening.** Otherwise every open looks like an update, and the document is downloaded and processed again and again. Use the platform's version number, etag or modification time, not a value from the download response.
3. **`remoteId` must be stable.** The same document has the same id in every source, and ideally keeps it when renamed or moved.
4. Return `not-modified` when `version` equals `knownVersion`. It saves a download.
5. `modifiedAt` is in milliseconds.
6. If the id of a source only means something within one account (everybody has a “My files”, for example), add `personal: true`, so that Mcode does not take two people's sources for the same place.
7. Batches can have any size. The helper library merges or splits them into pages. If there is nothing new for 20 seconds, it tells Mcode by itself that the listing is still going.

For files the library cannot read (slides, for example), add `unreadable: true` and use `"text"` as a placeholder for `format`: title and link are registered, the content is never requested. `documentFormatOf(fileName)` tells you whether the library can read a file.

There are four ways to return content:

| `kind`         | Use it for                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`         | The platform gives you Markdown, HTML or plain text. It can be any length, the helper library switches to a file                            |
| `sheets`       | Online spreadsheets. One entry per sheet, `rows` is a two-dimensional list of strings. Set `truncated: true` if you did not read everything |
| `file`         | Word, Excel, PDF and so on, parsed by Mcode. `path` comes from `downloadFile`. Small files can be passed as `bytes`                         |
| `not-modified` | Same version as before                                                                                                                      |

Download a file:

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

`request` and `downloadFile` already handle:

- timeouts, network failures and stalled downloads: they throw `offline`;
- 429, and 503 with `Retry-After`: they throw `rate-limited` with the time to try again;
- content over the limit: they stop and throw `document-too-large` instead of filling memory or disk;
- redirects: only within the same site by default. If you allow another site with `allowRedirect`, your token and custom headers are not sent there. `https` never falls back to `http`.

You can also call `context.fetch` directly. Do not use the global `fetch`: it does not stop when the account is disconnected, and its requests are missing from the monthly count that users see.

## Messages

To receive and send messages, declare `messages` in the `descriptor` of the manifest, with one grant for receiving and one for sending:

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

| Field         | Values                                                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `receive`     | `"poll"`: Mcode fetches on a schedule. `"push"`: you also implement `watch` and report new messages at once; the schedule still applies                                                                                            |
| `pollSeconds` | How often to fetch, in **seconds**. `active`, while the user is looking at the inbox: 10 to 3600. `idle`, the rest of the time: 60 to 86400, and not shorter than `active`. Both are required                                      |
| `send`        | `{ "notice": { "zh-CN": …, "en-US": … } }` if you can send. The notice is shown every time the user confirms a message: say in whose name it is sent and whether it can be recalled. Use `null` for read-only; do not leave it out |

Then return `messages` from the session. The methods and the details are in `ConnectorMessages` in the helper library, and the types of every manifest field are in `ConnectorManifest`. The rules are stricter than for documents:

- Mcode asks the user before it calls `send`. Where the user has set up auto-replies for a conversation, they confirm once, when they turn it on. A connector must not send anything on its own.
- **If you are not sure whether a message went out, return `{ state: "unknown" }` and never send it again yourself.** Only throw when you are sure that it was not sent. Only these codes count as sure: `message-refused`, `signed-out`, `permission-missing`, `blocked-by-admin`, `rate-limited`, `quota-exceeded`, `credential-unavailable`, `not-found` and `invalid-request`. `offline`, `platform-failed` and everything else are treated as not sure.
- When `poll` ends normally, the time range has been read completely. Put conversations you could not read in `gaps` with a reason. Do not treat them as having no messages. If the platform says that its search was incomplete, yield what you found and then throw `platform-failed` with `incomplete-search` as `detail`.
- Set `mentionedDirectly: true` only when a group message really mentions the user by name. Mentions of everyone, quotes and replies do not count. Automatic replies rely on it.
- `watch` is optional and gives live updates: call `onActivity()` when something is new, and Mcode fetches it with `poll`. It keeps running until `signal` aborts.
- The check command only reads messages. It never tries `send`. With `receive: "push"` it checks that `watch` keeps running.

## Tokens

`context.secrets.read()` returns the stored secrets. When an access token has expired and you need a new one, you must use `update`:

```ts
const { access } = await context.secrets.update(async (current) => {
  // Another window may have just refreshed it, so check first.
  if (Number(current.expiresAt) > Date.now() + 60_000) return current;
  const next = await refresh(String(current.refreshToken), context.signal);
  return { ...current, ...next };
});
```

A user may have several Mcode windows open. On many platforms a refresh token works only once, so if two of them refresh at the same time, the second one fails and the user has to sign in again. `update` makes sure that only one of them refreshes at a time, and that the result is stored before anything continues.

- Use `context.signal` for requests in there, not the `signal` of a single call. If the user cancels halfway, the platform may already have issued a new token.
- Finish within 60 seconds. After that the change is dropped.
- If the token can no longer be refreshed, throw `signed-out`. Mcode asks the user to sign in again.

## Errors

Throw only `ConnectorError`. Its code decides what Mcode does and what it tells the user. Any other exception, an unknown code, a program that quits or stops responding, and invalid replies are all reported to the user as a problem in the connector itself, not in the platform.

| Code                                                             | When to use it                                                             | What Mcode does                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `signed-out`                                                     | The token is invalid and cannot be refreshed                               | Stops syncing and asks the user to sign in again                      |
| `rate-limited`                                                   | Too many requests. Add `retryAt` if you know when to try again             | Waits until then                                                      |
| `quota-exceeded`                                                 | This month's quota is used up                                              | Same                                                                  |
| `offline`                                                        | Cannot connect, or timed out                                               | Retries                                                               |
| `platform-failed`                                                | The platform had an error                                                  | Retries                                                               |
| `platform-changed`                                               | The reply makes no sense                                                   | Says that the platform has changed and waits for your update          |
| `permission-missing`, `blocked-by-admin`                         | A grant is missing; an administrator has not enabled it                    | Tells the user where to fix it                                        |
| `source-not-found`                                               | The whole source is gone                                                   | Checks its documents one by one                                       |
| `source-incomplete`                                              | Too much content or nested too deeply, only part was listed                | Says that the list is incomplete, does not treat documents as missing |
| `link-unsupported`                                               | Not your link                                                              | Tells the user that this link cannot be used                          |
| `document-forbidden`, `document-restricted`                      | No access; copying or downloading is not allowed                           | Stops reading it and shows why                                        |
| `document-removed`, `document-unsupported`, `document-too-large` | Deleted; a type you cannot read; too large                                 | Same                                                                  |
| `login-denied`, `login-expired`, `login-failed`                  | The user refused; the QR code expired; sign-in failed for another reason   | Ends this sign-in and says why                                        |
| `message-refused`                                                | The platform refused this message, with the reason in `detail` (see below) | Tells the user that it was not sent                                   |
| `internal`                                                       | A bug in your program                                                      | Says that the connector itself had a problem, then retries            |

```ts
throw new ConnectorError("rate-limited", {
  retryAt: Date.now() + 60_000, // milliseconds since 1970
  detail: "daily-quota", // a short code, shown to the user and logged
  traceId: response.headers.get("x-request-id") ?? undefined, // for the platform's support team
});
```

`detail` may only contain letters, digits and `_ . : / -`, up to 100 characters. Anything else is dropped. Do not put platform messages, titles or names in it. For `message-refused` the only values are `blocked-content`, `unsupported-content`, `too-long`, `not-allowed`, `needs-app`, `recipient-unavailable`, `conversation-gone` and `quote-gone`.

For `permission-missing`, set `detail` to the `id` of the missing grant from `grants` in your manifest, for example `pages.read`. Mcode can then show an authorize button next to the document and read it again once the grant is there. The platform's own permission names do not help: they are treated as not knowing which grant is missing. If the user had given the grant and it was taken back, first report it as `missing` with `context.reportGrants`, then throw. Use `blocked-by-admin` for things that only an administrator can enable.

## The plugin.json manifest

It lives at `.zcode-plugin/plugin.json`. `connectors` is a list with up to 8 connectors per plugin.

| Field               | Content                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                | Lowercase letters, digits and `. _ -`, up to 64 characters. Never change it after publishing, accounts depend on it                      |
| `engines.connector` | The protocol version: `"^1.0.0"`                                                                                                         |
| `main`              | One `.mjs` inside the plugin folder, with all dependencies bundled                                                                       |
| `hosts`             | Domains it connects to, such as `api.example.com` or `*.example.com`. Use `"*"` if users enter the address. Shown to users, not enforced |
| `descriptor`        | What users get to see, listed below                                                                                                      |

`descriptor`:

| Field                    | Content                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                  | The product name                                                                                                                                                                                                                                                                                                                         |
| `capabilities.documents` | Leave it out if you do not sync documents. `listing`: `complete` if you can list everything, `search` if you can only search. `changes`: `poll` for now, `push` if the platform can notify you. Add `search: true` if you implement `search`; Mcode tells users that their search terms are sent to the platform. Leave it out otherwise |
| `capabilities.messages`  | Leave it out if you do not handle messages. `receive`, `pollSeconds` and `send` are all required; see [Messages](#messages) for their values and a full example                                                                                                                                                                          |
| `identity`               | `user` for the person, `bot` for a bot, `app` for a company app                                                                                                                                                                                                                                                                          |
| `approval`               | Whose approval is needed                                                                                                                                                                                                                                                                                                                 |
| `limits`                 | Limits on usage and scope                                                                                                                                                                                                                                                                                                                |
| `notices`                | Anything else users should know first, up to 10 entries                                                                                                                                                                                                                                                                                  |
| `grants`                 | At least 1. `feature` is `documents`, `messages` or `send`. Every declared capability needs a matching grant                                                                                                                                                                                                                             |
| `loginHosts`             | Domains of the sign-in page. Use `[]` if you sign in with a form                                                                                                                                                                                                                                                                         |
| `syncIntervalMinutes`    | How often to check for changes, in minutes, 5 to 1440, default 60. Users see it before they allow the connector                                                                                                                                                                                                                          |

All text for users needs both `zh-CN` and `en-US`. Titles can have up to 60 characters, descriptions up to 300. Unknown fields make the manifest invalid. The check command tells you which field it is.

## What it can and cannot do

A plugin can sync documents, receive messages and send messages as the user. **Letting AI edit documents or handle comments in them is not supported for plugins yet.** Users are told that the connector only reads before they allow it and before they sign in.

A connector is a program on the user's computer. Mcode limits it with Node's permission flags:

| It cannot                                                                                       | It can                                                                    |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Read files outside its own plugin folder and private folder                                     | Read and write its private folder `context.directory`                     |
| Write anywhere else, including its plugin folder                                                | Use Node's own modules: `node:crypto`, `node:http`, `node:zlib` and so on |
| Start other programs, child processes or worker threads                                         | **Use the network without limits**                                        |
| Load native `.node` modules, use `node:sqlite` or WASI                                          |                                                                           |
| Send signals to other processes                                                                 |                                                                           |
| Use more than 768 MB of memory in total, of which at most 256 MB for the JavaScript heap        |                                                                           |
| See the user's environment variables, except language, temporary folder, proxy and certificates |                                                                           |

**Network access is not limited.** `hosts` is only information for the user. Mcode cannot make sure that the program connects to these places only, nor keep it away from other services on the user's computer, and the approval page says so. Users therefore decide whether they trust you, not this list. State the author and the homepage clearly, and publish the source code.

Also good to know:

- The proxy and certificates from the user's settings apply automatically, both to `fetch` and to `node:http`. If the user changes the proxy, it takes effect the next time the connector starts.
- After a successful sign-in the private folder is renamed, so do not store absolute paths in files. It is deleted when the user signs out.
- The private folder is not encrypted. Do not write tokens to it.
- After 3 failures within 5 minutes (it quit, stopped responding or used too much memory), or 3 invalid replies in a row, Mcode stops the connector for 30 minutes and tells the user why.
- When the user disables, updates or removes the plugin, Mcode sends `shutdown` and ends the program after 1.5 seconds. When Mcode itself quits, it only waits 0.2 seconds. During an update, documents that are being opened are opened again with the new version, and a sign-in that is in progress has to be started again.

## Debugging

```sh
npx mcode-connector-check market/xinghe-wiki --account account.json
```

| Option                  | What it does                                                            |
| ----------------------- | ----------------------------------------------------------------------- |
| `--account <file>`      | What to enter in the sign-in form: `{"field key": "value"}`             |
| `--set <key=value>`     | Adds or replaces one field, can be repeated. Keep passwords in the file |
| `--yes`                 | Agrees to everything the sign-in asks the user to confirm               |
| `--connector <id>`      | Picks one if the plugin has several connectors                          |
| `--source <name or id>` | Which source to list, the first one by default                          |
| `--link <url>`          | Tries a link that a user would paste, and lists it                      |
| `--open <count>`        | Opens at most this many documents, 5 by default                         |
| `--revoke`              | Also tries to revoke access at the end                                  |

- If a step fails, the exit code is not zero, so you can use the command in automated checks.
- If the manifest declares search or messages but the program does not implement them, the check fails. If you implement them without declaring them, it warns you, because Mcode never calls them.
- A failure names the field, for example `documents/list.items[3].modifiedAt: missing`.
- Document text is never printed, and passwords and tokens are replaced with `***`. If they show up in a log or an error, the check fails.
- QR code and browser sign-in work too: the link is printed, open it on this computer.
- Tokens stay in memory. The private folder used for the check is a temporary one and is deleted at the end.

To see your own output, use `console.log` or `console.error`. The check command shows it with a leading `|`. In normal use Mcode only records how many lines there were, not what they said. To leave a trace on the user's computer, use `context.logger`:

```ts
context.logger.info("list-finished", { documents: 128, elapsedMs: 950 });
```

Event names and text values may only contain lowercase letters, digits and hyphens. Numbers and booleans are free. The limit is 60 entries per minute. Titles, names and addresses cannot get in, so users can send you their log without worrying.

Standard output belongs to the protocol. The helper library already sends `console.log` to standard error, so you do not have to think about it.

## Publish to your own marketplace

A marketplace is one `marketplace.json`. Users add its address in Mcode.

**A GitHub repository** is the easiest way: turn the `market/` folder from above into a public repository, with `marketplace.json` at the root and relative paths to the plugins. Commit the bundled `dist/connector.mjs` too, because nothing is built during installation. Users add `your-name/your-repository`.

**Your own website**: zip the plugin folder and state its address and SHA-256. Users add the address of `marketplace.json`.

```json
{
  "name": "xinghe-tools",
  "plugins": [
    {
      "name": "xinghe-wiki",
      "version": "1.0.0",
      "displayName": "Xinghe Wiki",
      "displayName_i18n": { "zh-CN": "星河知识库", "en-US": "Xinghe Wiki" },
      "description": "Connect Xinghe Wiki to Mcode.",
      "source": {
        "source": "url",
        "type": "zip",
        "url": "https://tools.example.com/xinghe-wiki-1.0.0.zip",
        "sha256": "the SHA-256 of the zip, 64 hexadecimal characters"
      }
    }
  ]
}
```

The top level of the zip is the content of the plugin folder (`.zcode-plugin`, `dist`). Plugin packages must be served over `https`.

For updates:

- Raise `version` in both `marketplace.json` and `plugin.json`. Users update in the plugin marketplace.
- Users have to allow the connector again if it asks for more grants, connects to more places, starts to use the platform's search (`documents.search`), changes its author or marketplace address, has different content under the same version, or goes back to an older version. Mcode tells them what changed. Other updates do not interrupt them.
- Never change the connector's `id`, the plugin's `name` or the marketplace's `name` after publishing. Together they are the full id of the connector. If it changes, the accounts of your users no longer find it.

To get into Mcode's default marketplace, [open a pull request](https://github.com/MAXHONG/mcode) that adds your source under `connector-plugins/<name>`. The steps are in [Publishing connector plugins](../plugins/connector-marketplace-publishing.md) (in Chinese).

## Protocol reference

You do not need this section if you use the helper library. This is protocol version 1: standard input and output, UTF-8, one JSON per line, [JSON-RPC 2.0](https://www.jsonrpc.org/specification). The full types are in [`contract.ts`](../../packages/shared/src/connector-protocol/contract.ts), which you can copy on its own.

```text
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"connectorId":"xinghe-wiki@xinghe-tools/wiki","appVersion":"4.4.1","mode":"account","directory":"/…/private folder"}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}
→ {"jsonrpc":"2.0","id":2,"method":"documents/list","params":{"source":{"remoteId":"ops"},"cursor":null}}
← {"jsonrpc":"2.0","id":"a1","method":"secrets/read","params":{}}
→ {"jsonrpc":"2.0","id":"a1","result":{"secrets":{"token":"…"}}}
← {"jsonrpc":"2.0","id":2,"result":{"items":[…],"complete":true}}
→ {"jsonrpc":"2.0","id":3,"method":"documents/open","params":{…}}
← {"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"request failed","data":{"code":"document-removed"}}}
```

Mcode calls the connector (when the time is up it sends `$/cancel` and gives up):

| Method                                 | Parameters                                                  | Result                                                                       | Time limit |
| -------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| `initialize`                           | `protocolVersion, connectorId, appVersion, mode, directory` | `protocolVersion`                                                            | 15 seconds |
| `signIn`                               | `grants, current`                                           | `identity, grants, secrets, note`                                            | none       |
| `revoke`                               | `{}`                                                        | `revoked`                                                                    | 2 minutes  |
| `documents/listSources`                | `cursor`                                                    | a page of sources                                                            | 2 minutes  |
| `documents/resolveLink`                | `url`                                                       | one source                                                                   | 2 minutes  |
| `documents/list`                       | `source, cursor`                                            | a page of documents                                                          | 2 minutes  |
| `documents/verify`                     | `documents`                                                 | `items: [{ remoteId, state }]`                                               | 2 minutes  |
| `documents/open`                       | `document, knownVersion, purpose`                           | the content                                                                  | 5 minutes  |
| `documents/search`                     | `terms, limit`                                              | `remoteIds`                                                                  | 2 minutes  |
| `messages/listConversations`           | `cursor`                                                    | a page of conversations                                                      | 2 minutes  |
| `messages/poll`                        | `from, to, cursor`                                          | a page of messages, plus `gaps`                                              | 2 minutes  |
| `messages/history`, `messages/refresh` | see `contract.ts`                                           | `items`                                                                      | 2 minutes  |
| `messages/watch`                       | `{}`                                                        | Do not answer until cancelled. An early answer means the connection was lost | none       |
| `messages/send`                        | `conversationId, replyTo, threadId, text, idempotencyKey`   | `state` is `sent`, `accepted` or `unknown`                                   | 1 minute   |
| `messages/confirmSend`                 | `receipt`                                                   | same                                                                         | 2 minutes  |
| `ping`, `shutdown`                     | `{}`                                                        | `{}`                                                                         | see below  |

Answer methods you do not implement with `-32601`.

The connector calls Mcode:

- Requests: `prompt/scan`, `prompt/prepareCallback`, `prompt/browser`, `prompt/form`, `prompt/confirm` and `prompt/working` (only during `signIn`); `secrets/read`; `secrets/begin` takes the lock and returns the latest secrets, `secrets/commit` stores them and releases the lock, `secrets/abort` gives up.
- Notifications: `grants/report`, `messages/activity`, `messages/state`, `usage/count` (how many more platform requests were made) and `log`.

Rules:

1. **Pages**: at most 200 items per page. Return `nextCursor` if there is another page and `complete: true` when the listing is done. Always return exactly one of the two.
2. **Size**: at most 8 MB per line and 100 MB per file. Write larger content to the private folder and return the relative path. Mcode deletes the file after reading it.
3. **Errors**: `error.data` is `{ code, detail?, traceId?, retryAt? }`. `message` is neither shown nor logged.
4. **Cancelling**: both sides can send `{"method":"$/cancel","params":{"id":…}}`. Stop as soon as you can and answer with an error.
5. **Usage**: send `usage/count` before the reply. Mcode uses it for the limit that the user has set.
6. **Exit**: on `shutdown`, answer and exit. The process is killed after 1.5 seconds. Also exit when standard input closes. There is a `ping` every 15 seconds. After 3 without an answer the process is killed.
7. **Validation**: every field is checked. An invalid reply is dropped as a whole and counts as a problem in the connector; 3 in a row stop it. Output on standard output that is not JSON counts too.
