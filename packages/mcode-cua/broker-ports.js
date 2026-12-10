/**
 * 运行时 producer 标记：与 package.json 的 `mcodeCuaPlaceholder: true` 成对出现（由包测试钉住）。
 * 桌面 Host 把本包 bundle 进产物，运行时读不到 package.json，只能靠这个导出判断
 * 「CUA 由进程内原生 daemon 执行，不需要闭源 Helper」。闭源 producer 不导出它。
 */
export const MCODE_CUA_PRODUCER_RUNTIME = "in-process-native-daemon";

export function isCuaPermissionStatusAvailable(result) {
  return Boolean(result) && typeof result === "object" && result.available === true;
}

export function shouldRunCuaScreenCaptureProbe(_state, _options) {
  return false;
}
