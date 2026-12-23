import { useMemo, useState } from "react";
import { INBOX_BROADCAST_CHANNEL, type IInboxService } from "@mcode/services";
import { INBOX_LIMITS, type InboxConversation } from "@mcode/shared";
import { useServiceQuery } from "@/panel-kit/index.js";
import { reportInboxFailure } from "./inboxErrors.js";
import { useInboxServices } from "./useInboxServices.js";
import { loadPages, useDebounced } from "./useInboxItems.js";

export type ConversationFilter = "all" | "followed" | "muted" | "unreadable";

export interface ConversationFilters {
  show: ConversationFilter;
  accountId: string | null;
  query: string;
}

export const DEFAULT_CONVERSATION_FILTERS: ConversationFilters = {
  show: "all",
  accountId: null,
  query: "",
};

/** 本机已经见过的会话。会话页、摘要和自动回复的选择器共用。 */
export function useConversations(service: IInboxService, filters: ConversationFilters) {
  const { broadcast } = useInboxServices();
  const query = useDebounced(filters.query.trim());
  const { show, accountId } = filters;
  const input = useMemo(
    () => ({
      ...(show === "all" ? {} : { filter: show }),
      ...(accountId ? { accountId } : {}),
      ...(query ? { query } : {}),
    }),
    [accountId, query, show],
  );
  const [expanded, setExpanded] = useState({ input, wanted: INBOX_LIMITS.pageSize as number });
  const wanted = expanded.input === input ? expanded.wanted : INBOX_LIMITS.pageSize;
  const load = useMemo(
    () => () =>
      loadPages<InboxConversation>(
        (page) => service.listConversations({ ...input, ...page }),
        wanted,
      ),
    [input, service, wanted],
  );
  const list = useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active: true,
    keepPrevious: true,
    report: (error) => reportInboxFailure("conversations", error),
  });
  return {
    ...list,
    loadMore: () => setExpanded({ input, wanted: wanted + INBOX_LIMITS.pageSize }),
  };
}
