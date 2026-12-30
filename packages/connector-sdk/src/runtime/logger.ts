import type { ConnectorLogFields, ConnectorLogger } from "../contract.js";
import type { Peer } from "./peer.js";

const EVENT = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
const CODE = /^[a-z0-9-]{1,40}$/u;
const MAX_FIELDS = 12;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;

/**
 * Mcode 只收固定格式的事件名和数字。这里先挡住不合格的，免得标题、网址不小心进了日志；
 * 每分钟最多 60 条，多出来的只报数量。
 */
export function createLogger(peer: Peer): ConnectorLogger {
  let windowStart = 0;
  let sent = 0;
  let dropped = 0;

  const write = (level: "info" | "warn", event: string, fields: ConnectorLogFields = {}) => {
    if (!EVENT.test(event)) {
      console.error("log event must be lower-case letters, digits and hyphens; it was not sent");
      return;
    }
    const now = Date.now();
    if (now - windowStart > WINDOW_MS) {
      if (dropped > 0)
        peer.notify("log", { level: "warn", event: "log-dropped", fields: { count: dropped } });
      windowStart = now;
      sent = 0;
      dropped = 0;
    }
    if (sent >= MAX_PER_WINDOW) {
      dropped++;
      return;
    }
    sent++;
    const safe = Object.entries(fields)
      .filter(([key, value]) => /^[a-zA-Z][a-zA-Z0-9]{0,31}$/u.test(key) && isSafeValue(value))
      .slice(0, MAX_FIELDS);
    peer.notify("log", { level, event, fields: Object.fromEntries(safe) });
  };
  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
  };
}

function isSafeValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "boolean" || (typeof value === "string" && CODE.test(value));
}
