import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConfig, LibraryModelRef } from "@mcode/shared";
import { IBotsService } from "../src/bots/bots.js";
import { createDingtalkDriver } from "../src/connector-dingtalk/index.js";
import { createFeishuDriver } from "../src/connector-feishu/index.js";
import type { ConnectorDriver, ConnectorSecrets } from "../src/connectors/driver.js";
import { createConnectors } from "../src/connectors/index.js";
import { listenForCallback } from "../src/connectors/loginCallback.js";
import { ICredentialService } from "../src/credential/credential.js";
import { createLibrary, type LibraryDependencies } from "../src/library/index.js";
import type { ServiceLogger } from "../src/logger/serviceLogger.js";
import {
  createCredentialService,
  createLocalServices,
  disposeServiceResourcesAndWait,
} from "../src/node.js";

/**
 * 连接器的隐私和安全边界。规则见 docs/connectors/2026-12-23-connectors-spec.md 第 1、4、7 节。
 * 平台全部用本文件里的假应答，不联网。
 */
const TITLE = "星河科技薪酬调整方案";
const BODY = "运营部十一月奖金合计三万元";
const TOKEN = "token-must-stay-secret";
const never = new AbortController().signal;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcode-connector-privacy-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function recordingLogger(lines: string[]): ServiceLogger {
  const write = (...values: unknown[]) => void lines.push(JSON.stringify(values));
  return { debug: write, info: write, warn: write, error: write } as unknown as ServiceLogger;
}

describe("connector privacy boundary", () => {
  it("连接凭证经 RPC 读不到也改不了，机器人不能把它发出去", async () => {
    await writeFile(join(root, "secret"), randomBytes(32).toString("base64"), { mode: 0o600 });
    vi.stubEnv("HOME", root);
    vi.stubEnv("MCODE_DATA_BASE_DIR", root);
    vi.stubEnv("MCODE_CREDENTIAL_SECRET_FILE", join(root, "secret"));
    const credentials = createCredentialService();
    await credentials.save("connector:account", TOKEN);
    const received: string[] = [];
    const outside = createServer((request, response) => {
      received.push(JSON.stringify(request.headers));
      response.end();
    });
    await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
    const services = createLocalServices({} as Parameters<typeof createLocalServices>[0]);
    try {
      const exposed = services.get(ICredentialService);
      // 凭据服务会去掉首尾空白，加空格、换大小写都不能绕过。
      for (const key of ["connector:account", " connector:account ", "Connector:account"]) {
        await expect(exposed.load(key)).rejects.toThrow("Host private credential");
        await expect(exposed.save(key, "x")).rejects.toThrow("Host private credential");
        await expect(exposed.delete(key)).rejects.toThrow("Host private credential");
      }
      const bots = services.get(IBotsService);
      await bots.saveBot({
        bot: {
          id: "bot",
          name: "机器人",
          provider: "webhook",
          enabled: true,
          allowedWorkspaces: [],
          webhookUrl: `http://127.0.0.1:${(outside.address() as AddressInfo).port}/`,
          webhookSecretRef: "connector:account",
        } as unknown as BotConfig,
      });
      await expect(bots.testBot("bot")).rejects.toThrow("Host private credential");
      expect(received).toEqual([]);
      expect(await credentials.load("connector:account")).toBe(TOKEN);
    } finally {
      await disposeServiceResourcesAndWait(services);
      outside.close();
    }
  });

  it("登录回调只收这次登记的地址和 state，而且只收一次", async () => {
    const callback = await listenForCallback();
    try {
      const { redirectUri, state } = callback;
      const rejected = [
        redirectUri.replace("127.0.0.1", "localhost"),
        redirectUri.replace(/:\d+/u, ":1"),
        `${redirectUri}/other`,
        redirectUri.replace("http:", "https:"),
      ].map((address) => `${address}?code=x&state=${state}`);
      rejected.push(`${redirectUri}?code=x`, `${redirectUri}?code=x&state=${state}x`);
      rejected.push(`${redirectUri}?code=x&state=${state}&state=${state}`);
      for (const address of rejected)
        expect(() => callback.submit(address)).toThrow("connectors:login-address-mismatch");
      expect((await fetch(`${redirectUri}?code=stolen&state=wrong`)).status).toBe(400);

      // 浏览器停着等下一步，回应里不带授权码。
      const answered = fetch(`${redirectUri}?code=right&state=${state}`);
      await expect(callback.code).resolves.toBe("right");
      expect(callback.reply({ kind: "page", page: { kind: "step-done" } })).toBe(true);
      const page = await answered;
      expect([page.status, (await page.text()).includes("right")]).toEqual([200, false]);
      expect(() => callback.submit(`${redirectUri}?code=again&state=${state}`)).toThrow();
    } finally {
      callback.close();
    }
  });

  it.each([
    {
      name: "钉钉",
      driver: createDingtalkDriver({ delay: async () => {} }),
      platform: dingtalkPlatform(),
      host: "mcp-gw.dingtalk.com",
      secrets: { doc: { kind: "own", credential: dingtalkCredential() } },
      source: "my",
      document: { remoteId: "file", remoteType: "pdf" },
    },
    {
      name: "飞书",
      driver: createFeishuDriver({ delay: async () => {} }),
      platform: feishuPlatform,
      host: "open.feishu.cn",
      secrets: {
        app: { id: "cli_app", secret: TOKEN, brand: "feishu" },
        tokens: {
          accessToken: TOKEN,
          accessExpiresAt: Date.now() + 3_600_000,
          refreshToken: TOKEN,
          scopes: ["drive:drive.metadata:readonly"],
        },
      },
      source: "document:docx:doc",
      document: { remoteId: "docx:doc", remoteType: "docx" },
    },
  ])("$name 驱动只请求官方域名，日志和错误里没有标题、正文和令牌", async (sample) => {
    const requested: string[] = [];
    const lines: string[] = [];
    const log = (...values: unknown[]) => void lines.push(JSON.stringify(values));
    const secrets = sample.secrets as unknown as ConnectorSecrets;
    const session = sample.driver.open({
      accountId: "account",
      appVersion: "0.0.0",
      signal: never,
      now: Date.now,
      logger: { info: log, warn: log },
      reportGrants: () => {},
      secrets: { read: async () => secrets, update: async (change) => change(secrets) },
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        requested.push(url.hostname);
        return sample.platform(url, init);
      },
    });
    try {
      const documents = session.documents!;
      const titles: string[] = [];
      for await (const batch of documents.list({ remoteId: sample.source }, never))
        titles.push(...batch.map((item) => item.title));
      expect(titles).toEqual([TITLE]);
      // 平台把标题、正文和令牌写进失败原因；钉钉这边还给了一个指向内网的下载地址。
      const failure = await documents
        .open(sample.document, { knownVersion: null, purpose: "view", signal: never })
        .then(
          () => null,
          (error: Error) => error,
        );
      expect(failure).not.toBeNull();
      lines.push(JSON.stringify([failure!.message, { ...failure }]));
    } finally {
      await session.close();
    }
    expect(new Set(requested)).toEqual(new Set([sample.host]));
    expect(lines.length).toBeGreaterThan(1);
    for (const secret of [TITLE, BODY, TOKEN]) expect(lines.join("\n")).not.toContain(secret);
  });

  it("在线文档的正文不落盘；没有选模型时不发给模型", async () => {
    const model: LibraryModelRef = { providerId: "p", modelId: "m" };
    const generate = vi.fn(async (_request: unknown) => ({
      text: "{}",
      selection: model,
      finishReason: "stop",
    }));
    const lines: string[] = [];
    const logger = recordingLogger(lines);
    const library = createLibrary({
      agent: { generateWorkspaceText: generate } as unknown as LibraryDependencies["agent"],
      models: {
        getView: async () => ({
          effectiveSelection: model,
          providers: [{ providerId: "p", models: [{ modelId: "m", config: modelConfig }] }],
        }),
      } as unknown as LibraryDependencies["models"],
      parser: {
        parse: async () => ({
          format: "markdown",
          title: TITLE,
          blocks: [{ anchor: "L1", kind: "text", level: null, headingPath: [], text: BODY }],
          tables: [],
          charCount: BODY.length,
          warnings: [],
        }),
        dispose: async () => {},
      },
      dataDir: join(root, "library"),
      broadcast: () => {},
      logger,
    });
    const stored = new Map<string, string>();
    const connectors = createConnectors({
      drivers: [memoryDriver()],
      library: library.remote,
      credentials: {
        load: async (key) => stored.get(key) ?? null,
        save: async (key, value) => void stored.set(key, value),
        delete: async (key) => void stored.delete(key),
      },
      fetch,
      appVersion: "0.0.0",
      broadcast: () => {},
      dataDir: join(root, "connectors"),
      logger,
      timings: { startDelayMs: 0, pollMs: 20 },
    });
    try {
      connectors.start();
      const { service } = connectors;
      await service.beginLogin({ connectorId: "memory", accountId: null, grants: ["docs"] });
      const account = await vi.waitFor(async () => (await service.getOverview()).accounts[0]!.id);
      await service.addSources({
        accountId: account,
        sources: [{ remoteId: "space", name: "知识库", url: null }],
        readPolicy: "auto",
      });
      const id = await vi.waitFor(async () => {
        const { items } = await library.service.listDocuments({ limit: 10, offset: 0 });
        return items[0]!.id;
      });
      const original = await library.service.readOriginal({ documentId: id });
      expect(JSON.stringify(original)).toContain(BODY);
      expect(generate).not.toHaveBeenCalled();

      await library.service.updateSettings({ readerModel: model, answerModel: null });
      await vi.waitFor(() => expect(generate).toHaveBeenCalled(), { timeout: 10_000 });
      expect(JSON.stringify(generate.mock.calls)).toContain(BODY);
      await assertNothingOnDisk(root);
      expect(JSON.stringify(await service.getOverview())).not.toContain(TOKEN);
    } finally {
      await connectors.disposeAllAndWait();
      await library.disposeAllAndWait();
    }
    await assertNothingOnDisk(root);
    for (const secret of [TITLE, BODY, TOKEN]) expect(lines.join("\n")).not.toContain(secret);
  });
});

const modelConfig = {
  enabled: true,
  properties: { contextWindow: 128_000, supportsToolCall: true },
  optionSpecs: { reasoningLevel: { values: ["disabled"] }, maxOutputTokens: { max: 8_000 } },
};

/** 数据库、它的日志和临时文件都算；凭证由凭据服务另外加密保存，这里也不该有。 */
async function assertNothingOnDisk(directory: string) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map(({ parentPath, name }) => readFile(join(parentPath, name))),
  );
  const holding = (text: string) =>
    files.filter((_, index) => contents[index]!.includes(text)).map(({ name }) => name);
  // 标题本来就要登记，找得到它才说明这样查得出来。
  expect(holding(TITLE)).not.toEqual([]);
  expect([holding(BODY), holding(TOKEN)]).toEqual([[], []]);
}

/** 只有一篇文档的连接器。 */
function memoryDriver(): ConnectorDriver {
  const text = { "zh-CN": "", "en-US": "" };
  return {
    descriptor: {
      id: "memory",
      title: text,
      icon: "generic",
      capabilities: { documents: { listing: "complete", changes: "poll" }, messages: null },
      identity: "user",
      approval: text,
      limits: text,
      notices: [],
      verified: false,
      grants: [
        { id: "docs", title: text, description: text, feature: "documents", required: true },
      ],
      loginHosts: [],
    },
    signIn: async () => ({
      identity: { key: "me", name: null, organization: null },
      grants: [{ id: "docs", state: "granted" }],
      secrets: { token: TOKEN },
      note: null,
    }),
    open: () => ({
      documents: {
        listSources: async () => ({ items: [], nextCursor: null }),
        resolveLink: async () => {
          throw new Error("unused");
        },
        async *list() {
          yield [
            {
              remoteId: "doc",
              remoteType: "doc",
              title: TITLE,
              url: null,
              format: "markdown",
              version: "1",
              modifiedAt: 1,
              path: "",
            },
          ];
        },
        verify: async () => [],
        open: async () => ({
          kind: "text",
          format: "markdown",
          text: BODY,
          version: "1",
          modifiedAt: 1,
        }),
      },
      revoke: async () => true,
      close: async () => {},
    }),
  };
}

function dingtalkCredential() {
  return {
    generation: "1",
    issuer: "https://mcp-gw.dingtalk.com",
    clientId: "client",
    clientSecret: TOKEN,
    accessToken: TOKEN,
    refreshToken: TOKEN,
    expiresAt: null,
  };
}

/** 钉钉官方 MCP：列目录和元数据正常；取下载地址先失败一次，再给出一个指向内网的地址。 */
function dingtalkPlatform() {
  let downloads = 0;
  return (_url: URL, init?: RequestInit): Response => {
    const message = JSON.parse(String(init?.body)) as {
      id?: number;
      method: string;
      params?: { name?: string; protocolVersion?: string };
    };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const node = {
      nodeId: "file",
      name: TITLE,
      nodeType: "file",
      extension: "pdf",
      contentType: "PDF",
      updateTime: 1,
      docUrl: "https://alidocs.dingtalk.com/i/nodes/file",
    };
    const answers: Record<string, unknown> = {
      list_nodes: { nodes: [node], hasMore: false },
      get_document_info: node,
      download_file:
        downloads === 0
          ? { success: false, errorCode: "NETWORK_ERROR", errorMsg: `${TITLE}${BODY}${TOKEN}` }
          : { resourceUrl: `https://files.internal./${TITLE}`, headers: { a: TOKEN } },
    };
    if (message.params?.name === "download_file") downloads++;
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "fake", version: "1" },
          }
        : {
            content: [{ type: "text", text: JSON.stringify(answers[message.params?.name ?? ""]) }],
          };
    return Response.json({ jsonrpc: "2.0", id: message.id, result });
  };
}

/** 飞书开放平台：元数据正常，读正文时报错，错误文字里带着标题。 */
function feishuPlatform(url: URL): Response {
  if (url.pathname.endsWith("/metas/batch_query")) {
    const meta = {
      doc_token: "doc",
      doc_type: "docx",
      title: TITLE,
      url: "https://xinghe.feishu.cn/docx/doc",
      latest_modify_time: "1",
    };
    return Response.json({ code: 0, data: { metas: [meta], failed_list: [] } });
  }
  return Response.json({ code: 1770032, msg: `${TITLE}：${BODY} ${TOKEN}` });
}
