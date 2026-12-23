import { ConnectorError } from "@mcode/shared";

/** 读取平台返回的字段。缺失或类型不对说明接口变了，直接报错，不猜。 */

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireObject(value: unknown): JsonObject {
  if (!isObject(value)) throw new ConnectorError("platform-changed");
  return value;
}

export function requireText(source: JsonObject, key: string): string {
  const value = source[key];
  if (typeof value !== "string") throw new ConnectorError("platform-changed");
  return value;
}

export function requireId(source: JsonObject, key: string): string {
  const value = requireText(source, key);
  if (!value) throw new ConnectorError("platform-changed");
  return value;
}

export function requireList(source: JsonObject, key: string): unknown[] {
  const value = source[key];
  if (!Array.isArray(value)) throw new ConnectorError("platform-changed");
  return value;
}

export function optionalText(source: JsonObject, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * 下一页的游标；没有下一页时为 null。说还有却不给游标、或重复给同一个，都不能当成列完了。
 */
export function nextPageCursor(source: JsonObject, seen: Set<string>): string | null {
  if (typeof source.hasMore !== "boolean") throw new ConnectorError("platform-changed");
  if (!source.hasMore) return null;
  return freshCursor(optionalText(source, "nextPageToken"), seen);
}

export function freshCursor(cursor: string | null, seen: Set<string>): string {
  if (!cursor || seen.has(cursor)) throw new ConnectorError("platform-changed");
  seen.add(cursor);
  return cursor;
}
