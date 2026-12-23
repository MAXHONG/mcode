import { useEffect, useMemo, useState } from "react";
import { INBOX_BROADCAST_CHANNEL, type IInboxService } from "@mcode/services";
import {
  INBOX_LIMITS,
  type InboxCategory,
  type InboxItemSummary,
  type InboxListInput,
  type InboxListResult,
} from "@mcode/shared";
import { useServiceQuery } from "@/panel-kit/index.js";
import { reportInboxFailure } from "./inboxErrors.js";
import { useInboxServices } from "./useInboxServices.js";

const SEARCH_DELAY_MS = 250;
/**
 * 停在收件箱时每分钟重读一次：服务据此知道用户正在看，会收得更勤；
 * 稍后处理的事项到时间后没有广播，也靠它出现。
 */
const WATCHING_MS = 60_000;

/** mine、rest 是没有指定模型时的两组：“找我的”和“其他”。 */
export type InboxCategoryFilter = "all" | "mine" | "rest" | InboxCategory;

export interface InboxFilters {
  view: InboxListInput["view"];
  category: InboxCategoryFilter;
  accountId: string | null;
  query: string;
}

export const DEFAULT_INBOX_FILTERS: InboxFilters = {
  view: "open",
  category: "all",
  accountId: null,
  query: "",
};

export const RULE_GROUPS = {
  mine: ["reply", "action"],
  rest: ["info", "other"],
} as const satisfies Record<string, readonly InboxCategory[]>;

/** 服务一次只按一个分类取；“全部”不带分类。 */
function categoriesOf(filter: InboxCategoryFilter): ReadonlyArray<InboxCategory | undefined> {
  if (filter === "all") return [undefined];
  if (filter === "mine" || filter === "rest") return RULE_GROUPS[filter];
  return [filter];
}

export function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** 重读时把已经展开的页一起读回来，刷新后列表不会缩回第一页。 */
export async function loadPages<Item extends { id: string }>(
  read: (page: { limit: number; offset: number }) => Promise<{ items: Item[]; total: number }>,
  wanted: number,
): Promise<{ items: Item[]; total: number }> {
  // 两页之间顺序可能变化，同一项只留一次。
  const items = new Map<string, Item>();
  let offset = 0;
  let total = 0;
  do {
    const page = await read({ limit: INBOX_LIMITS.pageSize, offset });
    total = page.total;
    if (page.items.length === 0) break;
    for (const item of page.items) items.set(item.id, item);
    offset += page.items.length;
  } while (offset < Math.min(wanted, total));
  return { items: [...items.values()], total };
}

async function loadItems(
  service: IInboxService,
  input: InboxListInput,
  filter: InboxCategoryFilter,
  wanted: number,
): Promise<InboxListResult> {
  const groups = await Promise.all(
    categoriesOf(filter).map((category) =>
      loadPages<InboxItemSummary>(
        (page) => service.listItems({ ...input, ...(category ? { category } : {}), ...page }),
        wanted,
      ),
    ),
  );
  const [only] = groups;
  if (groups.length === 1 && only) return only;
  return {
    items: groups
      .flatMap((group) => group.items)
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .slice(0, wanted),
    total: groups.reduce((sum, group) => sum + group.total, 0),
  };
}

export function useInboxItems(filters: InboxFilters, active: boolean) {
  const { inbox, broadcast } = useInboxServices();
  const query = useDebounced(filters.query.trim());
  const { view, category, accountId } = filters;
  const condition = useMemo(
    () => ({
      input: { view, ...(accountId ? { accountId } : {}), ...(query ? { query } : {}) },
      category,
    }),
    [accountId, category, query, view],
  );
  const [expanded, setExpanded] = useState({ condition, wanted: INBOX_LIMITS.pageSize as number });
  // 换了条件就从第一页开始。
  const wanted = expanded.condition === condition ? expanded.wanted : INBOX_LIMITS.pageSize;
  const load = useMemo(
    () => (inbox ? () => loadItems(inbox, condition.input, condition.category, wanted) : null),
    [condition, inbox, wanted],
  );
  const list = useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active,
    keepPrevious: true,
    repeatMs: WATCHING_MS,
    report: (error) => reportInboxFailure("list", error),
  });
  return {
    ...list,
    loadMore: () => setExpanded({ condition, wanted: wanted + INBOX_LIMITS.pageSize }),
  };
}
