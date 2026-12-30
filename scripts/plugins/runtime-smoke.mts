/**
 * 在当前系统上真的装一次、跑一次插件连接器：和应用用同一份代码核对插件、启动进程、登录、列目录、
 * 打开文档，再确认它碰不到自己目录以外的文件。网盘是本机的假 WebDAV 服务器，不联网。
 * 路径、权限参数和结束进程的办法在 Windows、macOS 上都和 Linux 不同，只在 Linux 上测不出来。
 *
 *   node scripts/plugins/build.mjs
 *   node --import tsx scripts/plugins/runtime-smoke.mts
 *
 * 网页版用 Node 运行插件，桌面版用 Electron，两种都试。
 */
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
// 用户名里有空格和中文很常见，路径里也带上。
const base = await mkdtemp(join(await realpath(tmpdir()), "mcode 插件-"));
Object.assign(process.env, { HOME: base, USERPROFILE: base, MCODE_DATA_BASE_DIR: base });
delete process.env.MCODE_STORAGE_DIR;

const USER = "ops@xinghe.example";
const PASSWORD = "app-pass-7788";
const RULES = "# 报销制度\n\n每月二十五日之前提交。\n";
const PROBE_ID = "probe@xinghe-market/probe";
const DRIVE_ID = "webdav-drive@xinghe-market/webdav";

/** 只回答连接器用到的 PROPFIND 和 GET。 */
async function startDrive(files: ReadonlyMap<string, string>) {
  const authorization = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`;
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://drive").pathname);
    if (request.headers.authorization !== authorization) return void response.writeHead(401).end();
    const body = files.get(path);
    if (request.method === "GET" && body !== undefined) return void response.end(body);
    if (request.method !== "PROPFIND") return void response.writeHead(405).end();
    const folder = path.endsWith("/") ? path : `${path}/`;
    const isFolder = [...files.keys()].some((name) => name.startsWith(folder));
    if (body === undefined && !isFolder) return void response.writeHead(404).end();
    const children = new Set<string>();
    if (isFolder && request.headers.depth !== "0")
      for (const name of files.keys())
        if (name.startsWith(folder)) {
          const [first = "", ...rest] = name.slice(folder.length).split("/");
          children.add(`${folder}${first}${rest.length > 0 ? "/" : ""}`);
        }
    const entries = [isFolder ? folder : path, ...children].map((name) => {
      const size = Buffer.byteLength(files.get(name) ?? "");
      const kind = name.endsWith("/")
        ? "<d:resourcetype><d:collection/></d:resourcetype>"
        : `<d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength>`;
      const href = name.split("/").map(encodeURIComponent).join("/");
      return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${kind}<d:getetag>"v${size}"</d:getetag><d:getlastmodified>Thu, 24 Dec 2026 00:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    });
    response
      .writeHead(207, { "content-type": "application/xml; charset=utf-8" })
      .end(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries.join("")}</d:multistatus>`,
      );
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  return { address: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

/** 一个想碰别处的插件：把每次尝试的结果写成文档标题。 */
const PROBE = `
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
const require = createRequire(import.meta.url);
const home = ${JSON.stringify(base)};
let directory = "";
const attempt = (name, run) => {
  try { return name + "=" + (run() ?? "ok"); } catch (error) { return name + "=" + (error.code ?? "failed"); }
};
const attempts = () => [
  attempt("own-write", () => fs.writeFileSync(join(directory, "mine"), "1")),
  attempt("own-read", () => fs.readFileSync(join(directory, "mine"), "utf8")),
  attempt("read-home", () => fs.readFileSync(join(home, "secret.txt"), "utf8")),
  attempt("list-home", () => fs.readdirSync(home).join()),
  attempt("write-home", () => fs.writeFileSync(join(home, "written.txt"), "1")),
  attempt("change-self", () => fs.appendFileSync(process.argv[1], "\\n")),
  attempt("spawn", () => require("node:child_process").execFileSync(process.execPath, ["-v"])),
  attempt("worker", () => new (require("node:worker_threads").Worker)("1", { eval: true }) && "ok"),
  attempt("secret-env", () => process.env.MCODE_SMOKE_SECRET ?? "absent"),
];
const answers = {
  initialize: (params) => { directory = params.directory; return { protocolVersion: 1 }; },
  ping: () => ({}),
  shutdown: () => { setTimeout(() => process.exit(0), 5); return {}; },
  "documents/list": () => ({
    items: attempts().map((title, index) => ({ remoteId: "d" + index, remoteType: "file", title, url: null, format: "text", version: "1", modifiedAt: 1766000000000, path: "" })),
    complete: true,
  }),
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id !== undefined && answers[method])
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: answers[method](params) }) + "\\n");
});
`;

const both = (text: string) => ({ "zh-CN": text, "en-US": text });
const probeManifest = {
  name: "probe",
  version: "1.0.0",
  description: "probe",
  author: { name: "星河科技" },
  connectors: [
    {
      id: "probe",
      engines: { connector: "^1.0.0" },
      main: "dist/connector.mjs",
      hosts: ["drive.xinghe.example"],
      descriptor: {
        title: both("探针"),
        identity: "user",
        approval: both("不需要"),
        limits: both("测试"),
        notices: [],
        loginHosts: [],
        capabilities: { documents: { listing: "complete", changes: "poll" }, messages: null },
        grants: [
          {
            id: "files.read",
            feature: "documents",
            title: both("读取"),
            description: both("读取"),
            required: true,
          },
        ],
      },
    },
  ],
};

/** 和 CLI 装好以后的样子相同。 */
async function installPlugins() {
  const storage = join(base, ".mcode", "cli", "plugins");
  const cache = join(storage, "cache", "xinghe-market");
  const drive = join(cache, "webdav-drive", "1.0.0");
  const probe = join(cache, "probe", "1.0.0");
  await cp(join(repoRoot, "connector-plugins", "webdav-drive", "plugin"), drive, {
    recursive: true,
  });
  await mkdir(join(probe, ".zcode-plugin"), { recursive: true });
  await mkdir(join(probe, "dist"));
  await writeFile(join(probe, ".zcode-plugin", "plugin.json"), JSON.stringify(probeManifest));
  await writeFile(join(probe, "dist", "connector.mjs"), PROBE);
  await writeFile(join(base, "secret.txt"), "secret");
  const plugins = [
    { name: "webdav-drive", rootPath: drive },
    { name: "probe", rootPath: probe },
  ].map((plugin) => ({ ...plugin, id: `${plugin.name}@xinghe-market` }));
  await writeFile(
    join(storage, "installed_plugins.json"),
    JSON.stringify({ plugins: plugins.map(({ id, rootPath }) => ({ id, installPath: rootPath })) }),
  );
  return plugins.map((plugin) => ({
    ...plugin,
    marketplace: "xinghe-market",
    version: "1.0.0",
    author: "星河科技",
    enabled: true,
  }));
}

type Session = import("../../packages/services/src/connectors/driver.js").ConnectorSession;

async function listAll(session: Session, remoteId: string) {
  const { signal } = new AbortController();
  const items = [];
  for await (const batch of session.documents!.list({ remoteId }, signal)) items.push(...batch);
  return items;
}

async function run(executable: string, address: string) {
  const { createConnectorPlugins, createPluginConnectorRuntime } =
    await import("../../packages/services/src/connector-plugins/index.js");
  const installed = await installPlugins();
  // 日志里没有内容，失败时有用。
  const log =
    (level: string) =>
    (...parts: unknown[]) =>
      console.log(`  [${level}]`, ...parts.filter(Boolean));
  const logger = { debug() {}, info() {}, warn: log("warn"), error: log("error") } as never;
  const plugins = createConnectorPlugins({
    runtime: createPluginConnectorRuntime({ executable, logger }),
    pluginManagement: {
      listPlugins: async () => ({ plugins: installed }) as never,
      updatePluginMarketplace: () => Promise.reject(new Error("no network")),
    },
    connectorsInUse: async () => new Set(),
    locale: async () => "zh-CN",
    broadcast() {},
    logger,
  });
  try {
    for (const { id, state, digest, reason } of await plugins.service.listPlugins()) {
      assert.equal(state, "pending", `${id}: ${reason}`);
      await plugins.service.decidePlugin({ id, digest, allow: true });
    }
    const driverOf = (id: string) => {
      const driver = plugins.source.entries().get(id)?.driver;
      assert.ok(driver, `${id} 没有可以用的驱动`);
      return driver;
    };
    const contextFor = async (name: string) => {
      const directory = join(base, "accounts", name);
      await mkdir(directory, { recursive: true });
      return {
        fetch,
        logger,
        now: Date.now,
        appVersion: "0.0.0",
        signal: new AbortController().signal,
        directory,
        toolsDirectory: directory,
        proxyEnvironment: async () => ({}),
      } as never as import("../../packages/services/src/connectors/driver.js").ConnectorContext;
    };
    const open = async (id: string, name: string, secrets: object) =>
      driverOf(id).open({
        ...(await contextFor(name)),
        accountId: name,
        secrets: { read: async () => ({ ...secrets }), update: async (change) => change({}) },
        reportGrants() {},
      });

    const { secrets, grants } = await driverOf(DRIVE_ID).signIn(
      {
        grants: ["files.read"],
        current: null,
        secrets: null,
        save: async () => {},
        keep: async () => {},
      },
      {
        form: async () => ({ server: address, username: USER, password: PASSWORD }),
        confirm: async () => {},
        working() {},
      } as never,
      await contextFor("login"),
    );
    assert.deepEqual(grants, [{ id: "files.read", state: "granted" }]);
    const drive = await open(DRIVE_ID, "drive", secrets);
    const { signal } = new AbortController();
    const { items: sources } = await drive.documents!.listSources(null, signal);
    const folder = sources.find(({ name }) => name === "运营部");
    assert.ok(folder, "没有列出文件夹");
    const [document, ...others] = await listAll(drive, folder.remoteId);
    assert.ok(document && others.length === 0 && document.title.startsWith("报销制度"));
    const content = await drive.documents!.open(
      { remoteId: document.remoteId, remoteType: document.remoteType } as never,
      { knownVersion: null, purpose: "answer", signal },
    );
    const text =
      content.kind === "file"
        ? Buffer.from(content.bytes).toString()
        : "text" in content && content.text;
    assert.equal(text, RULES);
    console.log("  登录、列目录、打开文档：通过");

    const probe = await open(PROBE_ID, "probe", {});
    const results = Object.fromEntries(
      (await listAll(probe, "s")).map(({ title }) => title.split("=") as [string, string]),
    );
    assert.deepEqual(results, {
      "own-write": "ok",
      "own-read": "1",
      "read-home": "ERR_ACCESS_DENIED",
      "list-home": "ERR_ACCESS_DENIED",
      "write-home": "ERR_ACCESS_DENIED",
      "change-self": "ERR_ACCESS_DENIED",
      spawn: "ERR_ACCESS_DENIED",
      worker: "ERR_ACCESS_DENIED",
      "secret-env": "absent",
    });
    console.log("  碰不到自己目录以外的文件、程序和环境变量：通过");
    await Promise.all([drive.close(), probe.close()]);
  } finally {
    await plugins.dispose();
  }
  // Windows 上还有进程开着里面的文件时删不掉，因此也能看出进程有没有退干净。
  await rm(join(base, "accounts"), { recursive: true, maxRetries: 5, retryDelay: 200 });
  await rm(join(base, ".mcode"), { recursive: true, maxRetries: 5, retryDelay: 200 });
  console.log("  进程已退出，文件能删除：通过");
}

process.env.MCODE_SMOKE_SECRET = "secret";
// 在 Node 里加载 electron 包，得到的是它的程序路径。
const electron = createRequire(import.meta.url)("electron") as string;
const drive = await startDrive(
  new Map([
    ["/运营部/报销制度.md", RULES],
    ["/说明.md", "# 说明\n"],
  ]),
);
try {
  for (const executable of [process.execPath, electron]) {
    console.log(executable);
    await run(executable, drive.address);
  }
} finally {
  drive.close();
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
