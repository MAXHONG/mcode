import {
  createRequestPacer,
  type RequestPacer,
  type RequestPriority,
} from "#src/connectors/driverKit.js";
import type { GrantId } from "./scopes.js";

interface RouteRule {
  /**
   * 每分钟最多几次。平台按“每个接口 × 每个应用”分别计算，每个人用的是自己的应用，
   * 所以在一个账号的会话里排队就够了。
   */
  perMinute: number;
  /** 本人没有同意时算哪一项授权缺失；用不了只是少一点内容的为 null。 */
  grant: GrantId | null;
}

const ROUTES = {
  "wiki-spaces": { perMinute: 100, grant: "documents" },
  "wiki-node": { perMinute: 100, grant: "documents" },
  "wiki-children": { perMinute: 100, grant: "documents" },
  "drive-root": { perMinute: 100, grant: "documents" },
  "drive-children": { perMinute: 1200, grant: "documents" },
  "document-facts": { perMinute: 1000, grant: "documents" },
  "permission-check": { perMinute: 100, grant: null },
  "document-search": { perMinute: 100, grant: null },
  "file-download": { perMinute: 300, grant: "documents" },
  "docx-info": { perMinute: 300, grant: "documents" },
  "docx-blocks": { perMinute: 300, grant: "documents" },
  "sheet-list": { perMinute: 1000, grant: "documents" },
  "sheet-values": { perMinute: 6000, grant: "documents" },
  "sheet-meta": { perMinute: 6000, grant: "documents" },
  "sheet-filter": { perMinute: 100, grant: null },
  "sheet-filter-views": { perMinute: 100, grant: "documents" },
  "sheet-dropdowns": { perMinute: 6000, grant: null },
  "sheet-protection": { perMinute: 6000, grant: null },
  "sheet-float-images": { perMinute: 100, grant: null },
  "bitable-app": { perMinute: 1200, grant: "documents" },
  "bitable-tables": { perMinute: 1200, grant: "documents" },
  "bitable-fields": { perMinute: 1200, grant: "documents" },
  "bitable-records": { perMinute: 1200, grant: "documents" },
  "bitable-record-get": { perMinute: 1200, grant: "documents" },
  "bitable-views": { perMinute: 1200, grant: "documents" },
  "comment-list": { perMinute: 1000, grant: "comments" },
  "comment-batch": { perMinute: 100, grant: "comments" },
  "comment-replies": { perMinute: 100, grant: "comments" },
  "document-version": { perMinute: 1000, grant: null },
  "user-names": { perMinute: 300, grant: null },
  "user-info": { perMinute: 1000, grant: null },
  "chat-list": { perMinute: 1000, grant: "messages" },
  "chat-info": { perMinute: 1000, grant: "messages" },
  "chat-mute": { perMinute: 1000, grant: null },
  "message-search": { perMinute: 100, grant: "messages" },
  "message-list": { perMinute: 1000, grant: "messages" },
  "message-batch": { perMinute: 1000, grant: "messages" },
  "message-get": { perMinute: 1000, grant: "messages" },
  "message-read": { perMinute: 1000, grant: null },
  // 平台另外限制同一个会话每秒 5 条。
  "message-send": { perMinute: 240, grant: "send" },
} as const satisfies Record<string, RouteRule>;

export type FeishuRoute = keyof typeof ROUTES;

export function grantOfRoute(route: FeishuRoute): GrantId | null {
  return ROUTES[route].grant;
}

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
      const scarce = ROUTES[route].perMinute <= SCARCE;
      const key = scarce ? `${route}:${priority}` : route;
      const pacer = pacers.get(key) ?? createRequestPacer(pace(route, priority));
      pacers.set(key, pacer);
      return pacer.run(priority, signal, task);
    },
  };
}

function pace(route: FeishuRoute, priority: RequestPriority) {
  const limit = ROUTES[route].perMinute;
  if (limit > SCARCE) {
    return { concurrency: CONCURRENCY, intervalMs: Math.ceil((60_000 / limit) * HEADROOM) };
  }
  return priority === "background"
    ? { concurrency: 1, intervalMs: SCARCE_BACKGROUND_INTERVAL_MS }
    : { concurrency: CONCURRENCY, intervalMs: SCARCE_INTERACTIVE_INTERVAL_MS };
}
