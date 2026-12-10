import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createComputerUseRuntime,
  DEFAULT_CUA_LEASE_IDLE_MS,
  resolveCuaLeaseIdleMs,
} from "../index.js";
import { MCODE_CUA_PRODUCER_RUNTIME } from "../broker-ports.js";
import {
  listNativeDaemonCandidates,
  resolveNativeDaemonBinary,
} from "../runtime/daemon-client.js";

type Call = { method: string; params: Record<string, unknown> };

/** 记录调用的假 daemon：capture_app 按 app_ref 名称返回不同 pid / state_id。 */
function createFakeDaemon() {
  const calls: Call[] = [];
  let seq = 0;
  const client = {
    calls,
    resets: 0,
    async call(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "capture_app") {
        seq += 1;
        const appRef = (params.app_ref ?? {}) as { name?: string };
        const name = appRef.name ?? "Front";
        const pid = name === "TextEdit" ? 200 : 100;
        return {
          state_id: `state-${name}-${seq}`,
          app: { pid, name, bundle_id: null, active: true },
          window: { index: 0, window_id: pid * 10, pid, title: name, bounds: [0, 0, 100, 100], main: true, focused: true, onscreen: true },
          elements: [],
          tree_text: `app: ${name}`,
          fingerprint: `fp-${name}-${seq}`,
        };
      }
      if (method === "health" || method === "request_access") {
        return { ready: true, platform: "darwin", accessibility: "granted", screen_recording: "granted", capabilities: [] };
      }
      return { ok: true };
    },
    async reset() {
      client.resets += 1;
    },
    async dispose() {},
  };
  return client;
}

function ctx(sessionId: string) {
  return { sessionId, runtimeScope: "main" as const, workspaceKey: "/tmp/ws" };
}

function payload(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content[0];
  return first?.type === "text" && first.text ? JSON.parse(first.text) : undefined;
}

describe("controller lease idle TTL", () => {
  it("持有者空闲超过 TTL 后其它会话可接管，并释放旧会话 daemon 句柄（回归：租约永不释放）", async () => {
    let clock = 1_000;
    const daemon = createFakeDaemon();
    const runtime = createComputerUseRuntime({ daemonClient: daemon, leaseIdleMs: 60_000, now: () => clock });

    const first = await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("A") });
    expect(first.isError).not.toBe(true);

    clock += 30_000;
    const busy = await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("B") });
    expect(busy.isError).toBe(true);
    expect(payload(busy)?.code).toBe("controller_busy");

    clock += 60_001;
    const takeover = await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("B") });
    expect(takeover.isError).not.toBe(true);
    expect(daemon.calls).toContainEqual({ method: "release_session", params: { session_id: "A" } });

    // 原持有者现在被拒绝（B 刚活跃过）
    const back = await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("A") });
    expect(payload(back)?.code).toBe("controller_busy");
    await runtime.dispose();
  });

  it("同一会话的后续调用刷新活跃时间，不会被 TTL 打断", async () => {
    let clock = 0;
    const daemon = createFakeDaemon();
    const runtime = createComputerUseRuntime({ daemonClient: daemon, leaseIdleMs: 10_000, now: () => clock });
    await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("A") });
    for (let i = 0; i < 5; i += 1) {
      clock += 8_000;
      await runtime.execute({ toolName: "key", arguments: { text: "a", app: "Finder" }, context: ctx("A") });
    }
    const busy = await runtime.execute({ toolName: "get_app_state", arguments: {}, context: ctx("B") });
    expect(payload(busy)?.code).toBe("controller_busy");
    await runtime.dispose();
  });

  it("stop_computer_control 与 closeSession 立即释放租约", async () => {
    const daemon = createFakeDaemon();
    const runtime = createComputerUseRuntime({ daemonClient: daemon, leaseIdleMs: 3_600_000 });
    await runtime.execute({ toolName: "get_app_state", arguments: {}, context: ctx("A") });
    await runtime.execute({ toolName: "stop_computer_control", arguments: {}, context: ctx("A") });
    expect((await runtime.execute({ toolName: "get_app_state", arguments: {}, context: ctx("B") })).isError).not.toBe(true);
    await runtime.closeSession(ctx("B"));
    expect((await runtime.execute({ toolName: "get_app_state", arguments: {}, context: ctx("C") })).isError).not.toBe(true);
    await runtime.dispose();
  });

  it("MCODE_CUA_LEASE_IDLE_MS 解析：合法值生效，非法/越界回退默认", () => {
    expect(resolveCuaLeaseIdleMs({})).toBe(DEFAULT_CUA_LEASE_IDLE_MS);
    expect(DEFAULT_CUA_LEASE_IDLE_MS).toBe(120_000);
    expect(resolveCuaLeaseIdleMs({ MCODE_CUA_LEASE_IDLE_MS: "30000" })).toBe(30_000);
    for (const bad of ["0", "-1", "abc", "1.5", "4999", "3600001"]) {
      expect(resolveCuaLeaseIdleMs({ MCODE_CUA_LEASE_IDLE_MS: bad })).toBe(DEFAULT_CUA_LEASE_IDLE_MS);
    }
  });
});

describe("action dispatch", () => {
  it("type 按 app_ref 使用该 App 最新 state_id（回归：固定用会话最近一次观察）", async () => {
    const daemon = createFakeDaemon();
    const runtime = createComputerUseRuntime({ daemonClient: daemon });
    await runtime.execute({ toolName: "get_app_state", arguments: { app: "TextEdit" }, context: ctx("A") });
    await runtime.execute({ toolName: "get_app_state", arguments: { app: "Finder" }, context: ctx("A") });
    await runtime.execute({ toolName: "type", arguments: { text: "hi", app: "TextEdit" }, context: ctx("A") });
    const typeCall = daemon.calls.find((c) => c.method === "type_text");
    expect(typeCall?.params.state_id).toBe("state-TextEdit-1");
    await runtime.dispose();
  });

  it("没有原生 daemon 时 request_access 如实返回 ready:false 与原因（回归：假装 ready）", async () => {
    const runtime = createComputerUseRuntime({ daemonClient: null });
    const access = payload(await runtime.execute({ toolName: "request_access", arguments: {}, context: ctx("A") }));
    expect(access.ready).toBe(false);
    expect(access.backend).toBe("mcode-js-fallback");
    expect(typeof access.message).toBe("string");
    const click = await runtime.execute({
      toolName: "left_click",
      arguments: { target: { type: "coordinate", x: 1, y: 1 } },
      context: ctx("A"),
    });
    expect(payload(click)?.code).toBe("broker_unavailable");
    expect(runtime.backend).toBe("mcode-js-fallback");
    await runtime.dispose();
  });

  it("queryHealth / resetNativeDaemon 走注入的 daemon 客户端", async () => {
    const daemon = createFakeDaemon();
    const runtime = createComputerUseRuntime({ daemonClient: daemon });
    expect((await runtime.queryHealth?.())?.accessibility).toBe("granted");
    await runtime.resetNativeDaemon?.();
    expect(daemon.resets).toBe(1);
    expect(await createComputerUseRuntime({ daemonClient: null }).queryHealth?.()).toBeUndefined();
    await runtime.dispose();
  });
});

describe("native daemon binary resolution", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function fakeRepo(): string {
    const root = mkdtempSync(join(tmpdir(), "mcode-cua-resolve-"));
    dirs.push(root);
    const pkg = join(root, "packages", "mcode-cua");
    mkdirSync(join(pkg, "native", "target", "release"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), "{}");
    return root;
  }

  it("bundle 后从模块文件位置向上找到 packages/mcode-cua 的 cargo 产物（回归：开发态静默降级）", () => {
    if (process.platform === "win32") return;
    const root = fakeRepo();
    const daemon = join(root, "packages", "mcode-cua", "native", "target", "release", "mcode-cua-daemon");
    writeFileSync(daemon, "#!/bin/sh\n");
    chmodSync(daemon, 0o755);
    const bundleDir = join(root, "packages", "desktop", "out", "host");
    mkdirSync(bundleDir, { recursive: true });
    const resolved = resolveNativeDaemonBinary({
      env: {},
      resourcesPath: undefined,
      moduleDir: join(root, "nowhere"),
      moduleFileDir: bundleDir,
      entryPath: undefined,
    });
    expect(resolved.path).toBe(daemon);
  });

  it("不可执行的候选与 workspace cwd 都不会被采用；找不到时给出尝试过的路径", () => {
    if (process.platform === "win32") return;
    const root = fakeRepo();
    const daemon = join(root, "packages", "mcode-cua", "native", "target", "release", "mcode-cua-daemon");
    writeFileSync(daemon, "not executable");
    chmodSync(daemon, 0o644);
    const workspace = fakeRepo();
    const previousCwd = process.cwd();
    process.chdir(workspace);
    try {
      const resolved = resolveNativeDaemonBinary({
        env: {},
        resourcesPath: undefined,
        moduleDir: join(root, "packages", "mcode-cua"),
        moduleFileDir: join(root, "packages", "mcode-cua", "runtime"),
        entryPath: undefined,
      });
      expect(resolved.path).toBeUndefined();
      expect(resolved.reason).toContain("mcode-cua-daemon binary was not found");
      expect(resolved.tried.some((p) => p.startsWith(workspace))).toBe(false);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("候选顺序：打包资源目录优先于包内产物，MCODE_CUA_DAEMON_BIN 最优先", () => {
    if (process.platform === "win32") return;
    const root = fakeRepo();
    const resources = join(root, "Resources");
    mkdirSync(join(resources, "cua-daemon"), { recursive: true });
    const packaged = join(resources, "cua-daemon", "mcode-cua-daemon");
    writeFileSync(packaged, "#!/bin/sh\n");
    chmodSync(packaged, 0o755);
    const candidates = listNativeDaemonCandidates({
      resourcesPath: resources,
      moduleDir: join(root, "packages", "mcode-cua"),
      moduleFileDir: join(root, "packages", "mcode-cua", "runtime"),
      entryPath: undefined,
      platform: "linux",
      arch: "x64",
    });
    expect(candidates[0]).toBe(packaged);
    expect(candidates).toContain(join(root, "packages", "mcode-cua", "bin", "linux-x64", "mcode-cua-daemon"));
    const explicit = join(root, "explicit-daemon");
    writeFileSync(explicit, "#!/bin/sh\n");
    chmodSync(explicit, 0o755);
    expect(
      resolveNativeDaemonBinary({ env: { MCODE_CUA_DAEMON_BIN: explicit }, resourcesPath: resources }).path,
    ).toBe(explicit);
  });
});

describe("open-source producer marker", () => {
  it("运行时标记与 package.json mcodeCuaPlaceholder 成对出现", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"));
    expect(manifest.mcodeCuaPlaceholder).toBe(true);
    expect(MCODE_CUA_PRODUCER_RUNTIME).toBe("in-process-native-daemon");
  });
});
