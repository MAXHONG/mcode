export declare function getDaemonBinaryFileName(platform?: NodeJS.Platform | string): string;

export declare function resolveNativeDaemonBinaryPath(options?: {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform | string;
  arch?: string;
}): string | undefined;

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
  dispose(): Promise<void>;
}
