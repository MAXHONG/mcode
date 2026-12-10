export declare function getDaemonBinaryFileName(platform?: NodeJS.Platform | string): string;

export declare const MCODE_CUA_DAEMON_BIN_ENV: "MCODE_CUA_DAEMON_BIN";

export interface NativeDaemonResolveOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform | string;
  arch?: string;
  /** 覆盖 process.resourcesPath（测试用；显式传 undefined 表示没有打包资源目录）。 */
  resourcesPath?: string | undefined;
  /** 覆盖本包根目录（测试用）。 */
  moduleDir?: string;
  /** 覆盖本模块文件所在目录，向上查找 packages/mcode-cua 的起点（测试用）。 */
  moduleFileDir?: string;
  /** 覆盖入口脚本路径（默认 process.argv[1]）；显式传 undefined 表示不按入口查找。 */
  entryPath?: string | undefined;
}

export interface NativeDaemonResolution {
  path?: string;
  tried: string[];
  reason?: string;
}

export declare function listNativeDaemonCandidates(options?: NativeDaemonResolveOptions): string[];

export declare function resolveNativeDaemonBinary(
  options?: NativeDaemonResolveOptions,
): NativeDaemonResolution;

export declare function resolveNativeDaemonBinaryPath(
  options?: NativeDaemonResolveOptions,
): string | undefined;

export declare class NativeDaemonError extends Error {
  code: string;
  actionSent: boolean;
  constructor(code: string, message: string, actionSent?: boolean);
}

export declare class NativeCuaDaemonClient {
  readonly binaryPath: string;
  constructor(binaryPath: string);
  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T>;
  /** 回收当前 daemon 子进程，下一次 call 懒启动新进程（不 dispose 客户端）。 */
  reset(): Promise<void>;
  dispose(): Promise<void>;
}
