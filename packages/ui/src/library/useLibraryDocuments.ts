import { useEffect, useMemo, useState } from "react";
import { LIBRARY_BROADCAST_CHANNEL, type ILibraryService } from "@mcode/services";
import type { LibraryListInput, LibraryListItem, LibraryListResult } from "@mcode/shared";
import { useLibraryQuery } from "./useLibraryQuery.js";
import { useLibraryServices } from "./useLibraryServices.js";

const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 250;

export type LibraryStatusFilter =
  | "all"
  | "attention"
  | "queued"
  | "listed"
  | "no-access"
  | "starred";

/** 在线文档的来源：某个产品，或其中一个知识库。知识库停止同步后选项会消失，因此带着名称。 */
export interface LibrarySourceFilter {
  connector: string;
  scope: { id: string; name: string } | null;
}

export interface LibraryDocumentFilters {
  query: string;
  status: LibraryStatusFilter;
  source: LibrarySourceFilter | null;
  department: string | null;
  docType: string | null;
}

export const NO_LIBRARY_FILTERS: LibraryDocumentFilters = {
  query: "",
  status: "all",
  source: null,
  department: null,
  docType: null,
};

export function hasLibraryFilters(filters: LibraryDocumentFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.status !== "all" ||
    filters.source !== null ||
    filters.department !== null ||
    filters.docType !== null
  );
}

function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** 重读时把已经展开的页一起读回来，刷新后列表不会缩回第一页。 */
async function loadPages(
  service: ILibraryService,
  input: LibraryListInput,
  wanted: number,
): Promise<LibraryListResult> {
  // 两页之间顺序可能变化，同一份文档只留一次。
  const items = new Map<string, LibraryListItem>();
  let offset = 0;
  let total = 0;
  do {
    const page = await service.listDocuments({ ...input, limit: PAGE_SIZE, offset });
    if (page.items.length === 0) break;
    for (const item of page.items) items.set(item.id, item);
    offset += page.items.length;
    total = page.total;
  } while (offset < Math.min(wanted, total));
  return { items: [...items.values()], total };
}

export function useLibraryDocuments(filters: LibraryDocumentFilters, active: boolean) {
  const { library } = useLibraryServices();
  const query = useDebounced(filters.query.trim());
  const { status, source, department, docType } = filters;
  const connector = source?.connector;
  const sourceScopeId = source?.scope?.id;
  const input = useMemo<LibraryListInput>(
    () => ({
      ...(query ? { query } : {}),
      ...(status === "starred" ? { starredOnly: true } : status === "all" ? {} : { status }),
      ...(sourceScopeId ? { sourceScopeId } : connector ? { connector } : {}),
      ...(department ? { department } : {}),
      ...(docType ? { docType } : {}),
    }),
    [connector, department, docType, query, sourceScopeId, status],
  );
  const [expanded, setExpanded] = useState({ input, wanted: PAGE_SIZE });
  // 换了条件就从第一页开始。
  const wanted = expanded.input === input ? expanded.wanted : PAGE_SIZE;
  const load = useMemo(
    () => (library ? () => loadPages(library, input, wanted) : null),
    [input, library, wanted],
  );
  const list = useLibraryQuery(load, {
    channel: LIBRARY_BROADCAST_CHANNEL,
    active,
    keepPrevious: true,
  });
  return {
    ...list,
    /** 当前结果对应的搜索词，用于标出命中的文字。 */
    query,
    loadMore: () => setExpanded({ input, wanted: wanted + PAGE_SIZE }),
  };
}
