import type { EmbeddedBrowserPermissionLogger } from "@desktop/main/embeddedBrowserPermissionPolicy.js";

/** 权限和设备选择的日志会带来源地址；公司网址只留动作和结果。 */
export function withoutOrigin(
  log: (...args: unknown[]) => void,
): EmbeddedBrowserPermissionLogger["info"] {
  return (...args) =>
    log(
      ...args.map((arg) => {
        if (!arg || typeof arg !== "object" || !("origin" in arg)) return arg;
        const { origin: _origin, ...rest } = arg;
        return rest;
      }),
    );
}
