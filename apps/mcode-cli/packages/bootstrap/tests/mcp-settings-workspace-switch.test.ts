import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createMcpConnectionPool } from "@mcode/adapters/mcp";
import type { McpPort, McpServerStatus } from "@mcode/contracts";
import { convertToMcodeAgentMcpServer, type McodeProtocolMcpServer } from "@mcode/shared";
import * as trustModule from "../src/workspace-mcp-trust/index.js";
const { createWorkspaceMcpTrust } = trustModule;
import { listMcpServers, setWorkspaceMcpTrust } from "../src/mcode-protocol/mcp.js";
import type { McodeProtocolAgentServerContext } from "../src/mcode-protocol/server-types.js";

const isolated = vi.hoisted(() => ({ home: undefined as string | undefined }));
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, homedir: () => isolated.home ?? actual.homedir() };
});
afterEach(async () => {
  const root = isolated.home;
  isolated.home = undefined;
  if (root) await rm(root, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "mcp-settings-switch-"));
  isolated.home = root;
  await mkdir(join(root, ".mcode/cli"), { recursive: true });
  await writeFile(
    join(root, ".mcode/cli/config.json"),
    JSON.stringify({ storage: { dir: join(root, "storage") }, plugins: { enabled: false } }),
  );
  return root;
}

it("跨 workspace 状态查询保持现有连接，显式切换后迟到 OAuth 不能复活旧连接", async () => {
  const root = await setup();
  const gate = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const starts: string[] = [];
  const pool = createMcpConnectionPool({
    idleGraceMs: 60_000,
    createAdapter: ({ serverName, config }) => {
      const label = config.type === "stdio" ? config.command : "oauth";
      let connected = false;
      const snapshot = (): McpServerStatus => ({
        status: connected ? "connected" : "connecting",
        transport: config.type,
        toolCount: connected ? 1 : 0,
        updatedAt: new Date().toISOString(),
        ...(!connected && serverName === "slow"
          ? {
              authorization: {
                type: "oauth_authorization_code" as const,
                authorizationUrl: "https://example.test/authorize",
                startedAt: new Date().toISOString(),
              },
            }
          : {}),
      });
      return {
        async connectServer() {
          starts.push(label);
          if (serverName === "slow") {
            await gate.promise;
            finished.resolve();
          }
          connected = true;
          return snapshot();
        },
        async status() {
          return { [serverName]: snapshot() };
        },
        async listTools() {
          return connected
            ? [{ serverName, name: label, description: label, inputSchema: { type: "object" } }]
            : [];
        },
        async disconnectServer() {},
        async close() {},
        async pingServer() {
          return true;
        },
      } as McpPort;
    },
  });
  const raw = pool.acquireLease();
  // 直接观察 gate 的整次配置收敛，避免用时间窗口判断旧任务已经结束。
  const completions: Promise<unknown>[] = [];
  const wrap = vi.spyOn(trustModule, "createWorkspaceMcpTrust").mockImplementation((options) => {
    const authority = createWorkspaceMcpTrust(options);
    const guard = authority.guard;
    authority.guard = (...args) => {
      const port = guard(...args);
      return new Proxy(port, {
        get(target, key) {
          if (key === "connectConfiguredServers")
            return (...input: Parameters<McpPort["connectConfiguredServers"]>) => {
              const pending = target.connectConfiguredServers(...input);
              completions.push(pending);
              return pending;
            };
          return Reflect.get(target, key, target);
        },
      });
    };
    return authority;
  });
  async function params(label: string) {
    const workspace = join(root, label);
    await mkdir(join(workspace, ".mcode"), { recursive: true });
    const config = { type: "stdio" as const, command: label, args: [] };
    await writeFile(
      join(workspace, ".mcode/config.json"),
      JSON.stringify({ mcp: { servers: { probe: config } } }),
    );
    const authority = createWorkspaceMcpTrust({ workingDirectory: workspace, env: {} });
    await authority.decide("probe", (await authority.inspect()).probe!.declarationDigest, true);
    return {
      workspace: { workspacePath: workspace, workspaceKey: workspace },
      mcpServers: [
        convertToMcodeAgentMcpServer("probe", config, "workspace")!,
      ] as McodeProtocolMcpServer[],
    };
  }
  try {
    const context = { deps: { env: {}, mcpPort: raw } } as McodeProtocolAgentServerContext;
    const a = await params("A"),
      b = await params("B"),
      c = await params("C");
    a.mcpServers.push({
      name: "fast",
      command: "user-fast",
      args: [],
      env: [],
      scope: "user",
    });
    a.mcpServers.push({
      name: "slow",
      type: "http",
      url: "https://example.test/mcp",
      headers: [],
      scope: "user",
    });
    const first = await listMcpServers(context, a);
    expect(first.statuses.slow?.authorization).toBeDefined();
    expect(first.statuses.fast?.status).toBe("connected");
    const foreignStatus = await listMcpServers(context, { ...b, mode: "status" });
    expect(foreignStatus.statuses.probe?.status).toBe("disconnected");
    expect(foreignStatus.statuses.fast).toBeUndefined();
    expect(foreignStatus.statuses.slow).toBeUndefined();
    const retainedStatus = await listMcpServers(context, { ...a, mode: "status" });
    expect(retainedStatus.statuses.fast?.status).toBe("connected");
    expect(retainedStatus.statuses.slow?.authorization).toBeDefined();
    expect(completions).toHaveLength(1);
    // 已批准的 A 不必再等 slow 的 OAuth 才能握手；后续切换仍必须释放它。
    expect((await raw.listTools()).map((tool) => tool.name).sort()).toEqual(["A", "user-fast"]);
    // 切换与连接都走真实 mcp/list 和连接池；只有远端握手由 barrier 控制。
    await listMcpServers(context, b);
    expect((await raw.listTools()).map((tool) => tool.name)).toEqual(["B"]);
    gate.resolve();
    await finished.promise;
    await completions[0];
    expect((await raw.listTools()).map((tool) => tool.name)).toEqual(["B"]);
    await listMcpServers(context, c);
    expect((await raw.listTools()).map((tool) => tool.name)).toEqual(["C"]);
    expect(starts.filter((name) => name === "A")).toHaveLength(1);
  } finally {
    gate.resolve();
    await Promise.allSettled(completions);
    wrap.mockRestore();
    await pool.close();
  }
});

it("状态读取期间显式切换 workspace 时丢弃旧请求的共享连接快照", async () => {
  const root = await setup();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const connected: McpServerStatus = {
    status: "connected",
    transport: "stdio",
    toolCount: 1,
    updatedAt: new Date().toISOString(),
  };
  const status = vi.fn(async () => ({ probe: connected }));
  const raw = {
    status,
    disconnectServer: vi.fn(async () => undefined),
    connectConfiguredServers: vi.fn(async () => ({ statuses: { probe: connected }, tools: [] })),
    listTools: vi.fn(async () => []),
  } as unknown as McpPort;
  const context = { deps: { env: {}, mcpPort: raw } } as McodeProtocolAgentServerContext;
  const params = (name: string) => ({
    workspace: { workspaceKey: name, workspacePath: root },
    mcpServers: [{ name: "probe", command: name, scope: "user", args: [], env: [] }],
  });
  await listMcpServers(context, params("A"));
  status.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return { probe: connected };
  });
  const pending = listMcpServers(context, { ...params("A"), mode: "status" });
  try {
    await entered.promise;
    await listMcpServers(context, params("B"));
  } finally {
    release.resolve();
  }
  expect((await pending).statuses.probe?.status).toBe("disconnected");
  expect(
    (await listMcpServers(context, { ...params("B"), mode: "status" })).statuses.probe?.status,
  ).toBe("connected");
});

it("mcp/list 的坏 fallback 邻项不拖垮用户 MCP 列表", async () => {
  const root = await setup(),
    workspace = join(root, "workspace");
  await mkdir(join(workspace, ".agents"), { recursive: true });
  await writeFile(
    join(workspace, ".agents/mcp.json"),
    JSON.stringify({ mcpServers: { bad: { command: "fake", description: "extra" } } }),
  );
  const context = { deps: { env: {} } } as McodeProtocolAgentServerContext;
  const result = await listMcpServers(context, {
    workspace: { workspacePath: workspace, workspaceKey: workspace },
    mcpServers: [{ name: "good", scope: "user", command: "fake", args: [], env: [] }],
    mode: "status",
  });
  expect(result.statuses.good).toBeDefined();
});

it("设置连接清理失败后，同一 workspace 可以重试", async () => {
  const root = await setup();
  const raw = {
    status: vi
      .fn()
      .mockRejectedValueOnce(new Error("transient status failure"))
      .mockResolvedValue({}),
    connectConfiguredServers: vi.fn(async () => ({ statuses: {}, tools: [] })),
    listTools: vi.fn(async () => []),
  } as unknown as McpPort;
  const context = { deps: { env: {}, mcpPort: raw } } as McodeProtocolAgentServerContext;
  const params = { workspace: { workspaceKey: root, workspacePath: root }, mcpServers: [] };
  await expect(listMcpServers(context, params)).rejects.toThrow("transient status failure");
  await expect(listMcpServers(context, params)).resolves.toEqual({ statuses: {} });
});

it("设置授权只通知相同 workspace 的活跃会话，刷新失败不改写已落盘的授权结果", async () => {
  const root = await setup(),
    workspace = join(root, "workspace");
  await mkdir(join(workspace, ".mcode"), { recursive: true });
  await writeFile(
    join(workspace, ".mcode/config.json"),
    JSON.stringify({ mcp: { servers: { probe: { type: "stdio", command: "fake" } } } }),
  );
  const authority = createWorkspaceMcpTrust({
    workingDirectory: workspace,
    workspaceIdentity: "identity-A",
    env: {},
  });
  const digest = (await authority.inspect()).probe!.declarationDigest;
  const refresh = vi.fn(async () => undefined),
    otherRefresh = vi.fn(async () => undefined);
  const context = {
    deps: { env: {} },
    logger: { warn: vi.fn() },
    sessions: new Map([
      [
        "a",
        {
          workspace: { workspaceKey: "identity-A", workspacePath: workspace },
          app: { reloadWorkspaceMcpTrust: refresh },
        },
      ],
      [
        "b",
        {
          workspace: { workspaceKey: "identity-B", workspacePath: workspace },
          app: { reloadWorkspaceMcpTrust: otherRefresh },
        },
      ],
    ]),
  } as unknown as McodeProtocolAgentServerContext;
  const params = {
    workspace: {
      workspaceKey: "identity-A",
      workspacePath: workspace,
      workspaceIdentity: "identity-A",
    },
    serverName: "probe",
    declarationDigest: digest,
    trusted: true,
  };
  expect(await setWorkspaceMcpTrust(context, params)).toEqual({ accepted: true });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(otherRefresh).not.toHaveBeenCalled();
  refresh.mockRejectedValueOnce(new Error("publication failed"));
  expect(await setWorkspaceMcpTrust(context, { ...params, trusted: false })).toEqual({
    accepted: true,
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(context.logger?.warn).toHaveBeenCalled();
  expect(
    await setWorkspaceMcpTrust(context, { ...params, declarationDigest: "b".repeat(64) }),
  ).toMatchObject({ accepted: false });
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("增量列表、热添加与只读工具快照不必等慢服务，旧批次迟到不复活已删除项", async () => {
  const root = await setup();
  const gate = Promise.withResolvers<void>();
  const starts: string[] = [];
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ serverName }) => {
      let connected = false;
      const status = (): McpServerStatus => ({
        status: connected ? "connected" : "connecting",
        transport: "stdio",
        toolCount: connected ? 2 : 0,
        updatedAt: new Date().toISOString(),
      });
      const tools = () =>
        connected
          ? ["ping", "widget"].map((toolName) => ({
              serverName,
              toolName,
              description: "Local tool",
              inputSchema: { type: "object" },
              visibility: toolName === "widget" ? ["app"] : ["model"],
            }))
          : [];
      return {
        async connectServer() {
          starts.push(serverName);
          if (serverName === "slow") await gate.promise;
          connected = true;
          return status();
        },
        async status() {
          return { [serverName]: status() };
        },
        async listTools() {
          return tools();
        },
        async close() {},
        async disconnectServer() {},
        getToolSnapshot() {
          return { [serverName]: { status: status(), tools: tools() } };
        },
      } as unknown as McpPort;
    },
  });
  const raw = pool.acquireLease();
  const context = { deps: { env: {}, mcpPort: raw } } as McodeProtocolAgentServerContext;
  const params = (names: string[]) => ({
    workspace: { workspaceKey: root, workspacePath: root },
    progressive: true,
    mcpServers: names.map((name) => ({ name, command: "stub", args: [], env: [], scope: "user" })),
  });
  try {
    const first = await listMcpServers(context, params(["slow", "fast"]));
    expect(first.pending).toBe(true);
    expect(first.statuses.slow?.status).toBe("connecting");
    expect(first.statuses.slow?.tools).toBeUndefined();
    const next = await listMcpServers(context, params(["slow", "added"]));
    expect(next.statuses.fast).toBeUndefined();
    const seen = await listMcpServers(context, { ...params(["slow", "added"]), mode: "status" });
    expect(seen.statuses.added?.tools).toEqual([
      { name: "ping", description: "Local tool" },
      { name: "widget", description: "Local tool", appOnly: true },
    ]);
    expect(starts.filter((n) => n === "added")).toHaveLength(1);
    const newest = await listMcpServers(context, params(["added"]));
    expect(newest.statuses.slow).toBeUndefined();
    gate.resolve();
    await vi.waitFor(async () => {
      const result = await listMcpServers(context, { ...params(["added"]), mode: "status" });
      expect(result.pending).not.toBe(true);
      expect(result.statuses.slow).toBeUndefined();
      expect(result.statuses.added?.tools).toHaveLength(2);
    });
    const old = await listMcpServers(context, {
      ...params(["added"]),
      progressive: undefined,
      mode: "status",
    });
    expect(old.statuses.added).not.toHaveProperty("tools");
  } finally {
    gate.resolve();
    await pool.close();
  }
});

it("真实 stdio：慢握手期间热添加带空格路径的服务，发现完整分页目录，读取状态不重复启动", async () => {
  const root = await setup();
  const dir = join(root, "MCP workspace with spaces");
  await mkdir(dir);
  const script = join(dir, "local server.mjs");
  const marker = join(dir, "starts.txt");
  await writeFile(
    script,
    `
    import { appendFileSync } from "node:fs";
    import { createInterface } from "node:readline";
    appendFileSync(process.argv[2], process.argv[3] + "\\n");
    for await (const line of createInterface({ input: process.stdin })) {
      const msg = JSON.parse(line);
      if (msg.id === undefined || process.argv[3] === "slow") continue;
      const page = msg.params?.cursor;
      const result = msg.method === "initialize" ? {
        protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "local", version: "1" }
      } : msg.method === "tools/list" ? {
        tools: [{ name: page ? "second" : "first", description: "fixture", inputSchema: { type: "object" } }],
        ...(page ? {} : { nextCursor: "page2" })
      } : {};
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    }
  `,
  );
  const { createMcpAdapterConnectionPool } = await import("@mcode/adapters/mcp");
  const { readFile } = await import("node:fs/promises");
  const pool = createMcpAdapterConnectionPool({ workingDirectory: dir });
  const raw = pool.acquireLease();
  const context = { deps: { env: {}, mcpPort: raw } } as McodeProtocolAgentServerContext;
  const params = (names: string[]) => ({
    workspace: { workspaceKey: dir, workspacePath: dir },
    progressive: true,
    mcpServers: names.map((name) => ({
      name,
      command: process.execPath,
      args: [script, marker, name],
      scope: "user",
      env: [],
      protocolVersion: "legacy",
      timeoutMs: 20_000,
    })),
  });
  try {
    await listMcpServers(context, params(["slow"]));
    await listMcpServers(context, params(["slow", "quick"]));
    await vi.waitFor(
      async () => {
        const view = await listMcpServers(context, {
          ...params(["slow", "quick"]),
          mode: "status",
        });
        expect(view.statuses.slow?.status).toBe("connecting");
        // 热添加的批次可以先结束，前一批次的慢握手仍须被观察到终态。
        expect(view.pending).toBe(true);
        expect(view.statuses.quick?.tools?.map((tool) => tool.name)).toEqual(["first", "second"]);
        expect((await readFile(marker, "utf8")).trim().split("\n").sort()).toEqual([
          "quick",
          "slow",
        ]);
      },
      { timeout: 8_000, interval: 100 },
    );
    expect(raw.getToolSnapshot().quick?.tools?.map((tool) => tool.toolName)).toEqual([
      "first",
      "second",
    ]);
  } finally {
    await pool.close();
  }
}, 15_000);

it("首次自定义 MCP 不等待插件解包，插件就绪后保留用户连接", async () => {
  const root = await setup();
  await writeFile(
    join(root, ".mcode/cli/config.json"),
    JSON.stringify({
      storage: { dir: join(root, "storage") },
      plugins: { enabled: true },
    }),
  );
  const gate = Promise.withResolvers<void>();
  const plugins = vi.fn(async () => {
    await gate.promise;
    return {
      commandRoots: [],
      diagnostics: [],
      hooks: {},
      skillRoots: [],
      plugins: [],
      mcpServers: {
        "plugin:local:extra": {
          source: { kind: "plugin" },
          type: "stdio",
          command: "extra",
        },
      },
    };
  });
  const starts: string[] = [];
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ serverName }) => {
      starts.push(serverName);
      const status: McpServerStatus = {
        status: "connected",
        transport: "stdio",
        toolCount: 0,
        updatedAt: new Date().toISOString(),
      };
      return {
        connectServer: async () => status,
        status: async () => ({ [serverName]: status }),
        listTools: async () => [],
        close: async () => {},
      } as unknown as McpPort;
    },
  });
  const raw = pool.acquireLease();
  const context = {
    deps: { env: {}, mcpPort: raw, pluginPreparation: { resolvePlugins: plugins } },
  } as unknown as McodeProtocolAgentServerContext;
  const params = {
    workspace: { workspacePath: root, workspaceKey: root },
    progressive: true,
    mcpServers: [{ name: "direct", command: "direct", scope: "user", args: [], env: [] }],
  };
  try {
    const view = await listMcpServers(context, params);
    expect(view.statuses.direct?.status).toBe("connected");
    expect(view.pending).toBe(true);
    expect(starts).toEqual(["direct"]);
    gate.resolve();
    await vi.waitFor(async () => {
      const result = await listMcpServers(context, { ...params, mode: "status" });
      expect(result.statuses["plugin:local:extra"]?.status).toBe("connected");
      expect(result.pending).not.toBe(true);
    });
    expect(starts).toEqual(["direct", "plugin:local:extra"]);
    expect(plugins).toHaveBeenCalledTimes(1);
  } finally {
    gate.resolve();
    await pool.close();
  }
});
