import { describe, expect, it } from "vitest";
import { createComputerUseRuntime } from "../index.js";
import { callBrokerMethod } from "../broker.js";
import { startInProcessComputerUseBroker } from "../broker-in-process.js";
import {
  createCuaProductMcpServerResolver,
  createProductCuaHelperHost,
} from "../broker-server.js";
import {
  BROKER_SOCKET_ENV,
  IN_PROCESS_BROKER_SOCKET,
  mintBrokerSocketPath,
} from "../broker-socket-path.js";
import {
  NativeCuaDaemonClient,
  resolveNativeDaemonBinaryPath,
} from "../runtime/daemon-client.js";
import { renderTreeOrDelta } from "../runtime/tree-diff.js";

describe("@mcode/mcode-cua native Rust engine & v3 SDK contract", () => {
  it("createComputerUseRuntime 对齐 v3 SDK 契约与未知工具 fail-closed", async () => {
    const runtime = createComputerUseRuntime();
    try {
      const ctx = {
        sessionId: "s-contract",
        runtimeScope: "main" as const,
        workspaceKey: "/tmp/ws",
      };

      const accessRes = await runtime.execute({
        toolName: "request_access",
        arguments: {},
        context: ctx,
      });
      expect(accessRes.isError).not.toBe(true);
      const accessText = accessRes.content[0];
      expect(accessText?.type).toBe("text");
      if (accessText?.type === "text") {
        const parsed = JSON.parse(accessText.text);
        expect(parsed.platform).toBe(process.platform);
        expect(typeof parsed.backend).toBe("string");
      }

      const unknownRes = await runtime.execute({
        toolName: "nonexistent_tool",
        arguments: {},
        context: ctx,
      });
      expect(unknownRes.isError).toBe(true);

      // 显式未知 frame_id 必须 fail-closed
      const badFrameRes = await runtime.execute({
        toolName: "left_click",
        arguments: {
          target: { type: "coordinate", x: 10, y: 20, frame_id: "frame-nonexistent" },
        },
        context: ctx,
      });
      expect(badFrameRes.isError).toBe(true);

      await runtime.execute({
        toolName: "stop_computer_control",
        arguments: {},
        context: ctx,
      });
    } finally {
      await runtime.dispose();
    }
  });

  it("增量树 Diff 仅在同窗口且变更较小时输出 delta，窗口切换或 disableDiffing 返回全量树", () => {
    const prevElements = [
      { index: 0, kind: "button", title: "Save", value: null, actions: ["Press"], bounds: { x: 10, y: 10, width: 60, height: 24 }, depth: 1, focused: false, enabled: true },
      { index: 1, kind: "textfield", title: "Title", value: "Draft", actions: [], bounds: { x: 10, y: 40, width: 200, height: 28 }, depth: 1, focused: false, enabled: true },
      { index: 2, kind: "button", title: "Cancel", value: null, actions: ["Press"], bounds: { x: 80, y: 10, width: 60, height: 24 }, depth: 1, focused: false, enabled: true },
    ];
    const nextElements = [
      prevElements[0],
      { ...prevElements[1], value: "Hello World", focused: true },
      prevElements[2],
    ];
    const win = { window_id: 101, title: "Editor" };

    const delta = renderTreeOrDelta({
      fullTreeText: "FULL_TREE",
      previousSnapshot: { stateId: "st-1", window: win, elements: prevElements },
      currentElements: nextElements,
      currentWindow: win,
      disableDiffing: false,
    });
    expect(delta.mode).toBe("delta");
    expect(delta.baseStateId).toBe("st-1");
    expect(delta.text).toContain("~   [1] textfield");
    expect(delta.text).toContain("Hello World");
    expect(delta.text).not.toContain("Save");

    const forcedFull = renderTreeOrDelta({
      fullTreeText: "FULL_TREE",
      previousSnapshot: { stateId: "st-1", window: win, elements: prevElements },
      currentElements: nextElements,
      currentWindow: win,
      disableDiffing: true,
    });
    expect(forcedFull.mode).toBe("full");
    expect(forcedFull.text).toBe("FULL_TREE");

    const switchedWindow = renderTreeOrDelta({
      fullTreeText: "DIALOG_TREE",
      previousSnapshot: { stateId: "st-1", window: win, elements: prevElements },
      currentElements: nextElements,
      currentWindow: { window_id: 202, title: "Confirm Dialog" },
      disableDiffing: false,
    });
    expect(switchedWindow.mode).toBe("full");
    expect(switchedWindow.text).toBe("DIALOG_TREE");
  });

  it("进程内 broker 与产品 MCP resolver 正确接线开源 CUA 运行时", async () => {
    await expect(
      callBrokerMethod({ method: "example", socketPath: "unused" }),
    ).rejects.toMatchObject({ code: "unavailable" });
    const broker = await startInProcessComputerUseBroker();
    expect(broker.socketPath).toBe(IN_PROCESS_BROKER_SOCKET);
    await broker.stop();

    const host = createProductCuaHelperHost();
    expect(host.socketPath).toBe(IN_PROCESS_BROKER_SOCKET);
    // 开源 producer 的 broker 环境唯一由 Agent spawn env（resolveCuaAgentSpawnEnv）注入，
    // resolver 对调用方实际传入的 MCP server 数组原样透传，不维护第二条注入路径。
    const resolver = createCuaProductMcpServerResolver(host);
    const servers = [{ name: "node_repl", type: "stdio", command: "node", args: [], env: {} }];
    await expect(resolver.resolveMcpServers(servers)).resolves.toBe(servers);
    await expect(resolver.resolveMcpServers(undefined)).resolves.toBeUndefined();

    expect(BROKER_SOCKET_ENV).toBe("MCODE_CUA_PERMISSION_BROKER_SOCKET");
    expect(IN_PROCESS_BROKER_SOCKET).toBe("in-process");
    expect(mintBrokerSocketPath()).toMatch(/\.sock$/u);
  });

  it("已编译原生 Rust mcode-cua-daemon 时可常驻低延迟完成 health 与 list_apps", async () => {
    const bin = resolveNativeDaemonBinaryPath();
    if (!bin) {
      // 未预编译原生二进制的纯 JS CI 环境跳过真机守护进程断言
      return;
    }
    const client = new NativeCuaDaemonClient(bin);
    try {
      const health = await client.call<{ version: string; platform: string; capabilities: string[] }>("health");
      expect(health.platform).toBe(process.platform);
      expect(Array.isArray(health.capabilities)).toBe(true);

      // 预热后连续调用应达到毫秒级响应
      const t0 = performance.now();
      const apps = await client.call<Array<{ pid: number; name: string | null }>>("list_apps");
      const elapsedMs = performance.now() - t0;
      expect(Array.isArray(apps)).toBe(true);
      expect(elapsedMs).toBeLessThan(1500);
    } finally {
      await client.dispose();
    }
  });
});
