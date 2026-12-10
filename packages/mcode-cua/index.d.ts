import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface ComputerUseRuntimeContext {
  sessionId: string;
  runtimeScope: "main" | "subagent";
  workspaceKey: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  turnId?: string;
  clientMode?: "web-remote-replayable" | "desktop-continuous";
  deliveryKind?: "web-remote-replayable" | "desktop-continuous";
  trace?: Record<string, unknown>;
}

export interface ComputerUseRuntimeExecuteInput {
  toolName: string;
  arguments?: unknown;
  context: ComputerUseRuntimeContext;
  signal?: AbortSignal;
}

/** daemon `health` 的结构（只读，不弹系统授权框）。 */
export interface NativeCuaDaemonHealth {
  version: string;
  platform: string;
  backend: string;
  ready: boolean;
  accessibility: string;
  screen_recording: string;
  capabilities: string[];
  message?: string;
}

export interface ComputerUseRuntime {
  readonly backend?: string;
  /** 没有原生 daemon 时的原因（尝试过的路径）；有 daemon 时为 undefined。 */
  readonly daemonUnavailableReason?: string;
  // 公共 broker 读取 MCP 元数据；占位返回同一结果类型，避免导出后丢失契约。
  execute(input: ComputerUseRuntimeExecuteInput): Promise<CallToolResult>;
  closeSession(context: ComputerUseRuntimeContext): Promise<void>;
  dispose(): Promise<void>;
  /** 只读健康查询；无 daemon 时返回 undefined。 */
  queryHealth?(options?: { signal?: AbortSignal }): Promise<NativeCuaDaemonHealth | undefined>;
  /** 回收 daemon 子进程，让下一次调用由新进程重新判定系统授权。 */
  resetNativeDaemon?(): Promise<void>;
}

/** 可注入的 daemon 客户端（测试或宿主复用同一客户端时使用）。 */
export interface ComputerUseDaemonClientLike {
  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T>;
  reset?(): Promise<void>;
  dispose(): Promise<void>;
}

export interface ComputerUseRuntimeOptions {
  brokerSocketPath?: string;
  refreshMarkerPath?: string;
  ensureBrokerAvailable?: () => Promise<void>;
  env?: Record<string, string | undefined>;
  /** 注入 daemon 客户端；显式传 null 表示禁用原生 daemon（走 JS 回退）。 */
  daemonClient?: ComputerUseDaemonClientLike | null;
  /** 控制权租约空闲 TTL（毫秒）；缺省读 MCODE_CUA_LEASE_IDLE_MS，默认 120000。 */
  leaseIdleMs?: number;
  /** 时钟注入（测试用）。 */
  now?: () => number;
}

export declare const MCODE_CUA_LEASE_IDLE_MS_ENV: "MCODE_CUA_LEASE_IDLE_MS";
export declare const DEFAULT_CUA_LEASE_IDLE_MS: number;
export declare function resolveCuaLeaseIdleMs(env?: Record<string, string | undefined>): number;

export declare function createComputerUseRuntime(
  options?: ComputerUseRuntimeOptions,
): ComputerUseRuntime;
