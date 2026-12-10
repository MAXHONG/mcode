import { describe, expect, it, vi } from "vitest";
import { IN_PROCESS_BROKER_SOCKET } from "@mcode/mcode-cua/broker/socketPath";
import {
  CUA_IN_PROCESS_BROKER_SOCKET,
  isOpenSourceCuaProducer,
  mapNativeCuaDaemonHealthToPermissionStatus,
  resolveCuaAgentSpawnEnv,
  type CuaAgentSpawnEnvInput,
} from "../src/cua-permission-broker/stableCuaTransport.js";

// 规则：docs/cua/2026-12-09-native-rust-cua-engine-spec.md §5.1 / §5.2。
const SOCKET = "MCODE_CUA_PERMISSION_BROKER_SOCKET";
const AUTHORITY = "MCODE_CUA_PLUGIN_AUTHORITY";
const UNAVAILABLE = "MCODE_CUA_PERMISSION_BROKER_UNAVAILABLE";
const RECIPE = "MCODE_CUA_WIN_HELPER_RECIPE";
const DAEMON_BIN = "MCODE_CUA_DAEMON_BIN";

function input(overrides: Partial<CuaAgentSpawnEnvInput>): CuaAgentSpawnEnvInput {
  return {
    platform: "linux",
    pluginEnabled: true,
    desktopLocal: true,
    placeholderProducer: true,
    mintAuthority: () => "a".repeat(32),
    resolveDarwinSocket: () => "/tmp/stable.sock",
    resolveWindowsPipe: () => "\\\\.\\pipe\\mcode-cua-helper-stable",
    resolveWindowsRecipe: async () => null,
    resolveDaemonBinary: () => "/opt/Mcode/resources/cua-daemon/mcode-cua-daemon",
    hostPid: 4242,
    ...overrides,
  };
}

describe("resolveCuaAgentSpawnEnv", () => {
  it("哨兵值与 node_repl 侧常量一致", () => {
    expect(CUA_IN_PROCESS_BROKER_SOCKET).toBe(IN_PROCESS_BROKER_SOCKET);
  });

  it("Linux 桌面注入进程内凭据组与 daemon 路径（回归：v4.2.0 Linux 分支整段缺失）", async () => {
    for (const placeholderProducer of [true, false]) {
      const env = await resolveCuaAgentSpawnEnv(input({ platform: "linux", placeholderProducer }));
      expect(env).toEqual({
        [SOCKET]: IN_PROCESS_BROKER_SOCKET,
        [AUTHORITY]: "a".repeat(32),
        [DAEMON_BIN]: "/opt/Mcode/resources/cua-daemon/mcode-cua-daemon",
      });
    }
  });

  it("Windows 开源 producer 不依赖 Helper recipe（回归：env 被整体替换为 UNAVAILABLE）", async () => {
    const resolveWindowsRecipe = vi.fn(async () => null);
    const env = await resolveCuaAgentSpawnEnv(
      input({ platform: "win32", placeholderProducer: true, resolveWindowsRecipe }),
    );
    expect(env[SOCKET]).toBe(IN_PROCESS_BROKER_SOCKET);
    expect(env[AUTHORITY]).toBe("a".repeat(32));
    expect(env[UNAVAILABLE]).toBeUndefined();
    expect(resolveWindowsRecipe).not.toHaveBeenCalled();
  });

  it("macOS 开源 producer 走进程内运行时", async () => {
    const env = await resolveCuaAgentSpawnEnv(
      input({ platform: "darwin", placeholderProducer: true }),
    );
    expect(env[SOCKET]).toBe(IN_PROCESS_BROKER_SOCKET);
  });

  it("daemon 解析不到时不注入 MCODE_CUA_DAEMON_BIN（node_repl 自行解析并如实报告）", async () => {
    const env = await resolveCuaAgentSpawnEnv(input({ resolveDaemonBinary: () => undefined }));
    expect(env).toEqual({ [SOCKET]: IN_PROCESS_BROKER_SOCKET, [AUTHORITY]: "a".repeat(32) });
  });

  it("真实 producer：macOS 稳定 socket、Windows recipe 维持原行为", async () => {
    expect(
      await resolveCuaAgentSpawnEnv(input({ platform: "darwin", placeholderProducer: false })),
    ).toEqual({ [SOCKET]: "/tmp/stable.sock", [AUTHORITY]: "a".repeat(32) });

    expect(
      await resolveCuaAgentSpawnEnv(input({ platform: "win32", placeholderProducer: false })),
    ).toEqual({ [UNAVAILABLE]: "broker_unavailable: windows helper recipe could not be resolved" });

    const recipe = { command: "node", entryPath: "e", root: "r", addonPath: "a", commandEnv: {} };
    const env = await resolveCuaAgentSpawnEnv(
      input({
        platform: "win32",
        placeholderProducer: false,
        resolveWindowsRecipe: async () => recipe,
      }),
    );
    expect(env[SOCKET]).toBe("\\\\.\\pipe\\mcode-cua-helper-stable");
    expect(JSON.parse(env[RECIPE] ?? "{}")).toEqual({ ...recipe, hostPid: 4242 });
  });

  it("插件关闭、非桌面本地 authority 的进程内路径、不支持的平台都不注入", async () => {
    expect(await resolveCuaAgentSpawnEnv(input({ pluginEnabled: false }))).toEqual({});
    // Linux Web（standalone-server）与 desktop-attached-remote 不得驱动 Host 所在机器的图形会话。
    expect(await resolveCuaAgentSpawnEnv(input({ desktopLocal: false }))).toEqual({});
    expect(
      await resolveCuaAgentSpawnEnv(
        input({ platform: "win32", placeholderProducer: true, desktopLocal: false }),
      ),
    ).toEqual({});
    expect(await resolveCuaAgentSpawnEnv(input({ platform: "freebsd" }))).toEqual({});
  });

  it("每次 spawn 生成新的 authority", async () => {
    let counter = 0;
    const mintAuthority = () => `auth-${++counter}`;
    const first = await resolveCuaAgentSpawnEnv(input({ mintAuthority }));
    const second = await resolveCuaAgentSpawnEnv(input({ mintAuthority }));
    expect(first[AUTHORITY]).not.toBe(second[AUTHORITY]);
  });
});

describe("open-source producer detection and settings status", () => {
  it("按 ports 运行时标记判定开源 producer", () => {
    expect(
      isOpenSourceCuaProducer({ MCODE_CUA_PRODUCER_RUNTIME: "in-process-native-daemon" }),
    ).toBe(true);
    expect(isOpenSourceCuaProducer({})).toBe(false);
    // 当前仓库装配的是开源 producer（package.json mcodeCuaPlaceholder: true）。
    expect(isOpenSourceCuaProducer()).toBe(true);
  });

  it("daemon health 映射为设置页权限状态，daemon 缺失时如实不可用（回归：永远 idle）", () => {
    expect(
      mapNativeCuaDaemonHealthToPermissionStatus(
        { ready: true, accessibility: "granted", screen_recording: "denied" },
        undefined,
      ),
    ).toEqual({
      grantOwner: "Mcode",
      grantOwnerDisplayName: "Mcode",
      accessibility: "granted",
      accessibilityProbeOk: true,
      screenRecording: "denied",
      screenCaptureProbeOk: false,
    });
    expect(
      mapNativeCuaDaemonHealthToPermissionStatus(
        { ready: false, accessibility: "weird", screen_recording: undefined },
        undefined,
      ),
    ).toMatchObject({
      accessibility: "unknown",
      accessibilityProbeOk: false,
      screenRecording: "unknown",
    });
    expect(mapNativeCuaDaemonHealthToPermissionStatus(undefined, "not found (tried: /x)")).toEqual({
      available: false,
      reason: "not found (tried: /x)",
    });
  });
});
