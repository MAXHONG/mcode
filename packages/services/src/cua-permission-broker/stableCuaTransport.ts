import { mintBrokerSocketPath } from "@mcode/mcode-cua/broker";
import * as cuaBrokerPorts from "@mcode/mcode-cua/broker/ports";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { resolveWindowsCuaRuntime } from "#src/cua-permission-broker/windowsCuaDevRuntime.js";

const logger = createServiceLogger("stable-cua-transport");

/**
 * 当前装配的 `@mcode/mcode-cua` 是否为开源 producer（进程内原生 daemon 运行时）。
 * Host 把 CUA 包 bundle 进产物，运行时读不到 package.json；改读 ports 子路径的运行时标记，
 * 闭源 producer 不导出该标记（namespace 读取不存在的导出为 undefined，不会构建失败）。
 */
export function isOpenSourceCuaProducer(
  ports: Record<string, unknown> = cuaBrokerPorts as Record<string, unknown>,
): boolean {
  return ports.MCODE_CUA_PRODUCER_RUNTIME === "in-process-native-daemon";
}

export interface StableCuaWinRecipe {
  command: string;
  entryPath: string;
  root: string;
  addonPath: string;
  commandEnv: Record<string, string>;
}

let stablePipeName: string | null = null;
let recipePromise: Promise<StableCuaWinRecipe | null> | null = null;
let recipeFailureLogged = false;

export function getStableCuaPipeName(): string {
  stablePipeName ??= mintBrokerSocketPath({ env: process.env });
  return stablePipeName;
}

export function resolveStableCuaWinRecipe(): Promise<StableCuaWinRecipe | null> {
  recipePromise ??= resolveWindowsCuaRuntime()
    .then((runtime) => ({
      command: runtime.command,
      entryPath: runtime.entryPath,
      root: runtime.root,
      addonPath: runtime.addonPath,
      commandEnv: runtime.commandEnv,
    }))
    .catch((error: unknown) => {
      if (!recipeFailureLogged) {
        recipeFailureLogged = true;
        logger.warn(
          undefined,
          `Windows CUA helper recipe unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      recipePromise = null;
      return null;
    });
  return recipePromise;
}

/** 与 `@mcode/mcode-cua/broker/socketPath` 的 IN_PROCESS_BROKER_SOCKET 同值（由 CUA 包测试钉住）。 */
export const CUA_IN_PROCESS_BROKER_SOCKET = "in-process";
const CUA_BROKER_SOCKET_ENV = "MCODE_CUA_PERMISSION_BROKER_SOCKET";
const CUA_BROKER_UNAVAILABLE_ENV = "MCODE_CUA_PERMISSION_BROKER_UNAVAILABLE";
const CUA_PLUGIN_AUTHORITY_ENV = "MCODE_CUA_PLUGIN_AUTHORITY";
const CUA_WIN_HELPER_RECIPE_ENV = "MCODE_CUA_WIN_HELPER_RECIPE";
const CUA_DAEMON_BIN_ENV = "MCODE_CUA_DAEMON_BIN";

export interface CuaAgentSpawnEnvInput {
  platform: NodeJS.Platform;
  /** 插件对当前 workspace 已启用（含 dev/internal 开关）。 */
  pluginEnabled: boolean;
  /** 只有 desktop-local authority 能驱动本机桌面；远端 / standalone server 一律不注入。 */
  desktopLocal: boolean;
  /** `@mcode/mcode-cua` 是开源占位 producer（package.json `mcodeCuaPlaceholder: true`）。 */
  placeholderProducer: boolean;
  /** 新 authority 随机数（每次 spawn 新生成）。 */
  mintAuthority: () => string;
  /** 真实 producer：macOS 稳定 broker socket。 */
  resolveDarwinSocket: () => string;
  /** 真实 producer：Windows 稳定 named pipe。 */
  resolveWindowsPipe: () => string;
  /** 真实 producer：Windows Helper recipe（null = 不可解析）。 */
  resolveWindowsRecipe: () => Promise<StableCuaWinRecipe | null>;
  /** Host 能解析到的原生 daemon 路径；进程内凭据时下发给 Agent/node_repl，保证用同一份二进制。 */
  resolveDaemonBinary?: () => string | undefined;
  hostPid: number;
}

/**
 * Agent spawn env 的 CUA 段（单一决策点，规则见 docs/cua/2026-12-09-native-rust-cua-engine-spec.md §5.1）。
 *
 * 修复原因（v4.2.1）：
 * - 旧实现只在 darwin/win32 注入凭据，Linux 桌面 Agent 永远拿不到 socket/authority，
 *   node_repl 因此不创建 CUA runtime（captureComputerUseRuntimeFromEnvironment 返回 undefined）。
 * - Windows 开源构建下 recipe 依赖 resources/tools/cua-helper/runtime-manifest.json，而占位
 *   producer 不打包该资源，env 被整体替换成 UNAVAILABLE。开源 producer 的运行时其实是进程内
 *   原生 daemon（createInProcessComputerUseRuntime → mcode-cua-daemon），不需要 Helper recipe。
 */
export async function resolveCuaAgentSpawnEnv(
  input: CuaAgentSpawnEnvInput,
): Promise<Record<string, string>> {
  if (!input.pluginEnabled) return {};
  const { platform } = input;
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return {};

  const useInProcessRuntime = input.placeholderProducer || platform === "linux";
  if (useInProcessRuntime) {
    // 进程内运行时直接驱动 Host 所在机器的桌面：只允许桌面本地 authority。
    // standalone-server（Linux Web 等）与 desktop-attached-remote 的 Host 不在用户眼前的桌面上，
    // 不得因为能起 daemon 就去操作那台机器的图形会话。真实 producer 的 darwin/win32 分支保持原行为。
    if (!input.desktopLocal) return {};
    const daemonBinary = input.resolveDaemonBinary?.();
    return {
      [CUA_BROKER_SOCKET_ENV]: CUA_IN_PROCESS_BROKER_SOCKET,
      [CUA_PLUGIN_AUTHORITY_ENV]: input.mintAuthority(),
      ...(daemonBinary ? { [CUA_DAEMON_BIN_ENV]: daemonBinary } : {}),
    };
  }

  if (platform === "darwin") {
    return {
      [CUA_BROKER_SOCKET_ENV]: input.resolveDarwinSocket(),
      [CUA_PLUGIN_AUTHORITY_ENV]: input.mintAuthority(),
    };
  }

  const recipe = await input.resolveWindowsRecipe();
  if (!recipe) {
    return {
      [CUA_BROKER_UNAVAILABLE_ENV]:
        "broker_unavailable: windows helper recipe could not be resolved",
    };
  }
  return {
    [CUA_BROKER_SOCKET_ENV]: input.resolveWindowsPipe(),
    [CUA_PLUGIN_AUTHORITY_ENV]: input.mintAuthority(),
    [CUA_WIN_HELPER_RECIPE_ENV]: JSON.stringify({ ...recipe, hostPid: input.hostPid }),
  };
}

export interface NativeCuaDaemonHealthLike {
  ready?: boolean;
  platform?: string;
  accessibility?: string;
  screen_recording?: string;
  message?: string;
}

type CuaPermissionStateValue = "granted" | "stale" | "denied" | "unknown";

function toCuaPermissionState(value: string | undefined): CuaPermissionStateValue {
  return value === "granted" || value === "denied" || value === "stale" ? value : "unknown";
}

/**
 * 开源 producer 下把 daemon `health`（只读、不弹授权框）映射为设置页权限状态。
 * 修复原因：开源构建的 Helper 安装器是会 reject 的占位，旧 getStatus 只会走 Helper 启动
 * 流程并永远返回 idle，设置页无法反映 daemon 的真实授权（spec §5.2）。
 * screenCaptureProbeOk 恒为 false：只读刷新不主动抓屏（与 shouldRunCuaScreenCaptureProbe 约定一致）。
 */
export function mapNativeCuaDaemonHealthToPermissionStatus(
  health: NativeCuaDaemonHealthLike | undefined,
  unavailableReason: string | undefined,
):
  | {
      grantOwner: string;
      grantOwnerDisplayName: string;
      accessibility: CuaPermissionStateValue;
      accessibilityProbeOk: boolean;
      screenRecording: CuaPermissionStateValue;
      screenCaptureProbeOk: false;
    }
  | { available: false; reason: string } {
  if (!health) {
    return {
      available: false,
      reason: unavailableReason ?? "Native mcode-cua-daemon is unavailable in this build.",
    };
  }
  const accessibility = toCuaPermissionState(health.accessibility);
  return {
    grantOwner: "Mcode",
    grantOwnerDisplayName: "Mcode",
    accessibility,
    accessibilityProbeOk: accessibility === "granted" && health.ready === true,
    screenRecording: toCuaPermissionState(health.screen_recording),
    screenCaptureProbeOk: false,
  };
}

export function __resetStableCuaTransportForTest(): void {
  stablePipeName = null;
  recipePromise = null;
  recipeFailureLogged = false;
}
