import {
  createRequestPacer,
  type RequestPacer,
  type RequestPriority,
} from "#src/connectors/driverKit.js";

/**
 * 每分钟最多几次。平台按“每个接口 × 每个应用”分别计算，每个人用的是自己的应用，
 * 所以在一个账号的会话里排队就够了。
 */
const PER_MINUTE = {
  "wiki-spaces": 100,
  "wiki-node": 100,
  "wiki-children": 100,
  "drive-root": 100,
  "drive-children": 1200,
  "document-facts": 1000,
  "permission-check": 100,
  "document-search": 100,
  "file-download": 300,
  "docx-blocks": 300,
  "sheet-list": 1000,
  "sheet-values": 6000,
  "bitable-app": 1200,
  "bitable-tables": 1200,
  "bitable-fields": 1200,
  "bitable-records": 1200,
  "user-names": 300,
  "user-info": 1000,
} as const;

export type FeishuRoute = keyof typeof PER_MINUTE;

const CONCURRENCY = 4;
/** 比上限慢一点，给同一个应用的别的进程留余地。 */
const HEADROOM = 1.15;
/** 每分钟只有一百次的接口：后台匀速用三分之二，剩下的让用户正在等的请求不排队直接用。 */
const SCARCE = 100;
const SCARCE_BACKGROUND_INTERVAL_MS = 900;
const SCARCE_INTERACTIVE_INTERVAL_MS = 100;

export interface RoutePacers {
  run<T>(
    route: FeishuRoute,
    priority: RequestPriority,
    signal: AbortSignal,
    task: () => Promise<T>,
  ): Promise<T>;
}

export function createRoutePacers(): RoutePacers {
  const pacers = new Map<string, RequestPacer>();
  return {
    run(route, priority, signal, task) {
      const scarce = PER_MINUTE[route] <= SCARCE;
      const key = scarce ? `${route}:${priority}` : route;
      const pacer = pacers.get(key) ?? createRequestPacer(pace(route, priority));
      pacers.set(key, pacer);
      return pacer.run(priority, signal, task);
    },
  };
}

function pace(route: FeishuRoute, priority: RequestPriority) {
  const limit = PER_MINUTE[route];
  if (limit > SCARCE) {
    return { concurrency: CONCURRENCY, intervalMs: Math.ceil((60_000 / limit) * HEADROOM) };
  }
  return priority === "background"
    ? { concurrency: 1, intervalMs: SCARCE_BACKGROUND_INTERVAL_MS }
    : { concurrency: CONCURRENCY, intervalMs: SCARCE_INTERACTIVE_INTERVAL_MS };
}
