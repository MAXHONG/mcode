import { ConnectorError } from "@mcode/shared";

/** 平台返回都是不可信数据：字段缺失或类型不对时一律当作接口变了，不猜。 */
export type Fields = Record<string, unknown>;

export function platformChanged(): ConnectorError {
  return new ConnectorError("platform-changed");
}

export function fieldsOf(value: unknown): Fields {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Fields;
  throw platformChanged();
}

export function listOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  throw platformChanged();
}

/** 不能为空的字符串，例如各种 token。 */
export function textOf(value: unknown): string {
  if (typeof value === "string" && value) return value;
  throw platformChanged();
}

/** 可以没有；空字符串也算没有。 */
export function optionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value;
  throw platformChanged();
}

export function countOf(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw platformChanged();
}

export function flagOf(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw platformChanged();
}

/** 平台的编辑时间是秒，多数接口写成字符串。 */
export function secondsOf(value: unknown): number {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text === "string" && /^\d{1,12}$/u.test(text)) return Number(text);
  throw platformChanged();
}

/** 消息的时间是毫秒，写成字符串。 */
export function millisecondsOf(value: unknown): number {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text === "string" && /^\d{1,15}$/u.test(text)) return Number(text);
  throw platformChanged();
}

/** 搜索消息的时间是带时区的 ISO 8601，只精确到秒。 */
export function isoTimeOf(value: unknown): number {
  const time = Date.parse(textOf(value));
  if (Number.isNaN(time)) throw platformChanged();
  return time;
}

export interface Page {
  items: unknown[];
  /** 没有下一页时为 null。 */
  next: string | null;
}

/**
 * 读一页列表。数组一项都没有时平台可能整个省略它，但翻页标记必须在：两个都没有说明
 * 返回的根本不是列表，不能当成空的。
 */
export function pageOf(data: Fields, listKey: string, tokenKey = "page_token"): Page {
  const hasMore = flagOf(data.has_more);
  const items = data[listKey] ?? [];
  if (!(listKey in data) && Object.keys(data).some((key) => !PAGE_KEYS.has(key))) {
    throw platformChanged();
  }
  return { items: listOf(items), next: hasMore ? textOf(data[tokenKey]) : null };
}

const PAGE_KEYS = new Set(["has_more", "page_token", "next_page_token", "total"]);

/** 一页一页读到最后。因为权限过滤，中间可能有空页，只能看翻页标记。 */
export async function* eachPage(
  read: (pageToken: string | null) => Promise<Page>,
): AsyncGenerator<unknown[], void, undefined> {
  const seen = new Set<string>();
  let token: string | null = null;
  do {
    const page: Page = await read(token);
    yield page.items;
    token = page.next;
    // 同一个标记出现两次会永远翻不完。
    if (token !== null && seen.has(token)) throw platformChanged();
    if (token !== null) seen.add(token);
  } while (token !== null);
}

export async function allPages(
  read: (pageToken: string | null) => Promise<Page>,
): Promise<unknown[]> {
  const items: unknown[] = [];
  for await (const page of eachPage(read)) items.push(...page);
  return items;
}
