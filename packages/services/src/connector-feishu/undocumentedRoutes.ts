import type { ConnectorLogger } from "#src/connectors/driver.js";
import { isLocalFailure } from "./apiErrors.js";
import { createExpiringMap } from "./expiringMap.js";
import { grantOfRoute, type FeishuRoute } from "./routes.js";

const REMEMBERED_MS = 24 * 60 * 60_000;

/**
 * 有些接口只出现在飞书自己的命令行工具里，没有公开文档，随时可能变。它们只用来少发请求或多一点
 * 信息：用不了时返回 null，由调用方换别的办法，一天之内不再试。
 */
export interface UndocumentedRoutes {
  attempt<T>(route: FeishuRoute, run: () => Promise<T>): Promise<T | null>;
}

export function createUndocumentedRoutes(context: {
  now(): number;
  logger: ConnectorLogger;
}): UndocumentedRoutes {
  const gone = createExpiringMap<FeishuRoute, true>({
    now: () => context.now(),
    ttlMs: REMEMBERED_MS,
    limit: 10,
  });
  return {
    async attempt(route, run) {
      if (gone.get(route)) return null;
      try {
        return await run();
      } catch (error) {
        if (!isLocalFailure(error)) throw error;
        const forbidden = error.code === "permission-missing";
        if (forbidden && grantOfRoute(route)) throw error;
        if (forbidden || error.code === "platform-changed") {
          gone.set(route, true);
          context.logger.warn("feishu optional interface unavailable", { route, code: error.code });
        }
        return null;
      }
    },
  };
}
