/**
 * mcode-cua-runtime 对外契约：跨平台原生 Rust Computer Use 守护进程客户端与增量树 Diff 渲染契约。
 */
export interface NativeDaemonCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface NativeDaemonClientContract {
  readonly binaryPath: string;
  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: NativeDaemonCallOptions,
  ): Promise<T>;
  dispose(): Promise<void>;
}

export interface TreeDiffResult {
  mode: "full" | "delta";
  text: string;
  baseStateId?: string;
}
