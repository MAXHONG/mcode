import { ConnectorError } from "@mcode/shared";

/** 钉钉的时间参数和返回都是不带时区的北京时间，精确到秒，和电脑的时区无关。 */
const OFFSET_MS = 8 * 60 * 60_000;

export function beijingTime(milliseconds: number, round: "down" | "up" = "down"): string {
  const seconds = round === "up" ? Math.ceil(milliseconds / 1000) : Math.floor(milliseconds / 1000);
  return new Date(seconds * 1000 + OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

/** 带时区的写法，给会自己换算时间的命令用。 */
export function beijingInstant(milliseconds: number, round: "down" | "up" = "down"): string {
  return `${beijingTime(milliseconds, round).replace(" ", "T")}+08:00`;
}

export function parseBeijingTime(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 1e12) return value;
  if (typeof value === "string") {
    const text = value.trim();
    if (/^\d{13}$/u.test(text)) return Number(text);
    const local = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/u.test(text);
    const parsed = Date.parse(local ? `${text.replace(" ", "T")}+08:00` : text);
    if (Number.isFinite(parsed) && (local || /(?:Z|[+-]\d{2}:?\d{2})$/u.test(text))) return parsed;
  }
  throw new ConnectorError("platform-changed");
}
