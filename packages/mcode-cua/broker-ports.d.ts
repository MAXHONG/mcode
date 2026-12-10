import type {
  CuaPermissionState,
  CuaPermissionStatus,
  CuaPermissionStatusQueryOptions,
  CuaPermissionStatusResult,
  CuaPermissionRestartOptions,
  CuaPermissionRestartResult,
  ICuaPermissionService,
} from "./broker.d.ts";

/** 开源 producer 的运行时标记；闭源 producer 不导出（值为 undefined）。 */
export declare const MCODE_CUA_PRODUCER_RUNTIME: "in-process-native-daemon";

export declare function isCuaPermissionStatusAvailable(
  result: CuaPermissionStatusResult | undefined,
): result is CuaPermissionStatus;

export declare function shouldRunCuaScreenCaptureProbe(
  state: CuaPermissionState | undefined,
  options?: CuaPermissionStatusQueryOptions,
): boolean;

export type {
  CuaPermissionState,
  CuaPermissionStatus,
  CuaPermissionStatusResult,
  CuaPermissionStatusQueryOptions,
  CuaPermissionRestartOptions,
  CuaPermissionRestartResult,
  ICuaPermissionService,
};
