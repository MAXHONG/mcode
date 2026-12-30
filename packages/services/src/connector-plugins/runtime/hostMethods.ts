import { ConnectorError, type ConnectorToHost } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorLogger } from "#src/connectors/driver.js";

/** 连接器可以调用的方法。登录进程和账号进程各有一组。 */
export interface HostMethods {
  /** 没有这个方法时返回 null。 */
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> | null;
  /** 内容不合格时返回 false。 */
  notify(method: string, params: unknown): boolean;
  /** 进程已经退出。 */
  close(): void;
  counts(): Record<string, number>;
}

type RequestHandler = (params: unknown, signal: AbortSignal) => Promise<unknown>;
type NotificationHandler = (params: unknown) => boolean;

export type RequestEntry = [method: keyof ConnectorToHost, handler: RequestHandler];
export type NotificationEntry = [method: string, handler: NotificationHandler];

/** 参数不合格时回应 invalid-request，由连接器自己处理。 */
export function onRequest<M extends keyof ConnectorToHost, T>(
  method: M,
  schema: z.ZodType<T>,
  run: (params: T, signal: AbortSignal) => Promise<ReturnType<ConnectorToHost[M]>>,
): RequestEntry {
  return [
    method,
    async (params, signal) => {
      const parsed = schema.safeParse(params);
      if (!parsed.success) throw new ConnectorError("invalid-request");
      return run(parsed.data, signal);
    },
  ];
}

export function onNotification<T>(
  method: string,
  schema: z.ZodType<T>,
  run: (params: T) => void,
): NotificationEntry {
  return [
    method,
    (params) => {
      const parsed = schema.safeParse(params);
      if (parsed.success) run(parsed.data);
      return parsed.success;
    },
  ];
}

const MAX_LOGS_PER_MINUTE = 60;
const MAX_LOG_FIELDS = 12;
/** 只收短码：连接器可能把标题、令牌写进日志。 */
const shortCode = (maxChars: number) =>
  z
    .string()
    .max(maxChars)
    .regex(/^[a-z0-9-]+$/u);
const logSchema = z.object({
  level: z.enum(["info", "warn"]),
  event: shortCode(64),
  fields: z.record(z.string(), z.unknown()).optional(),
});
const fieldName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,31}$/u);
const fieldValue = z.union([shortCode(40), z.number(), z.boolean()]);

/** 不合格的一项去掉，其余照记。加上前缀，它就盖不掉我们自己记的连接器和账号。 */
function safeFields(fields: Record<string, unknown>): Record<string, string | number | boolean> {
  const kept = Object.entries(fields).flatMap(([name, value]) => {
    const parsed = fieldValue.safeParse(value);
    return parsed.success && fieldName.safeParse(name).success
      ? [[`plugin.${name}`, parsed.data] as const]
      : [];
  });
  return Object.fromEntries(kept.slice(0, MAX_LOG_FIELDS));
}

export function createHostMethods(options: {
  logger: ConnectorLogger;
  requests: readonly RequestEntry[];
  notifications?: readonly NotificationEntry[];
  onClose?(): void;
}): HostMethods {
  const { logger } = options;
  let windowStartedAt = 0;
  let logsInWindow = 0;
  let droppedLogs = 0;
  /** 日志写得不对不影响使用，不算返回了不合格的内容。 */
  const writeLog: NotificationHandler = (params) => {
    const parsed = logSchema.safeParse(params);
    const now = performance.now();
    if (now - windowStartedAt > 60_000) {
      windowStartedAt = now;
      logsInWindow = 0;
    }
    if (!parsed.success || ++logsInWindow > MAX_LOGS_PER_MINUTE) {
      droppedLogs++;
      return true;
    }
    const { level, event, fields = {} } = parsed.data;
    logger[level]("connector plugin event", { event, ...safeFields(fields) });
    return true;
  };
  const requests = new Map<string, RequestHandler>(options.requests);
  const notifications = new Map<string, NotificationHandler>([
    ...(options.notifications ?? []),
    ["log", writeLog],
  ]);
  return {
    request: (method, params, signal) => requests.get(method)?.(params, signal) ?? null,
    // 不认识的通知按协议忽略，不算出错。
    notify: (method, params) => notifications.get(method)?.(params) ?? true,
    close: () => options.onClose?.(),
    counts: () => ({ droppedLogs }),
  };
}
