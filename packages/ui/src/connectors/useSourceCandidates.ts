import { useCallback, useEffect, useRef, useState } from "react";
import {
  ConnectorError,
  type ConnectorIssueCode,
  type ConnectorSourceCandidate,
} from "@mcode/shared";
import { useConnections } from "./connectionsController.js";
import { reportConnectorFailure } from "./connectorErrors.js";

export interface SourceCandidates {
  items: ConnectorSourceCandidate[];
  loading: boolean;
  issue: ConnectorIssueCode | null;
  hasMore: boolean;
  /** 读下一页；上一次失败时从失败的那一页重读。 */
  loadMore(): void;
  /** 从头重读：平台上没变，但哪些正在同步可能变了。 */
  reload(): void;
  /** 解析粘贴的链接，结果排在最前面。失败时抛出原错误。 */
  resolveLink(url: string): Promise<ConnectorSourceCandidate>;
}

interface ListState {
  items: ConnectorSourceCandidate[];
  cursor: string | null;
  complete: boolean;
  loading: boolean;
  issue: ConnectorIssueCode | null;
}

const INITIAL: ListState = {
  items: [],
  cursor: null,
  complete: false,
  loading: true,
  issue: null,
};

/** 可以加入同步的来源，一页一页读。 */
export function useSourceCandidates(accountId: string): SourceCandidates {
  const { service } = useConnections();
  const [state, setState] = useState(INITIAL);
  const active = useRef(true);

  const load = useCallback(
    async (cursor: string | null) => {
      setState((previous) => ({ ...previous, loading: true, issue: null }));
      try {
        const page = await service.browseSources({ accountId, kind: "list", cursor });
        if (!active.current) return;
        setState((previous) => ({
          items: appendNew(previous.items, page.items),
          cursor: page.nextCursor,
          complete: page.nextCursor === null,
          loading: false,
          issue: null,
        }));
      } catch (error) {
        if (!active.current) return;
        const issue = reportConnectorFailure("browse", error);
        setState((previous) => ({ ...previous, loading: false, issue }));
      }
    },
    [accountId, service],
  );

  useEffect(() => {
    active.current = true;
    void load(null);
    return () => {
      active.current = false;
    };
  }, [load]);

  const resolveLink = useCallback(
    async (url: string) => {
      const page = await service.browseSources({ accountId, kind: "link", url });
      const [candidate] = page.items;
      if (!candidate) throw new ConnectorError("source-not-found");
      setState((previous) => ({
        ...previous,
        items: [
          candidate,
          ...previous.items.filter((item) => item.remoteId !== candidate.remoteId),
        ],
      }));
      return candidate;
    },
    [accountId, service],
  );

  const { cursor } = state;
  return {
    items: state.items,
    loading: state.loading,
    issue: state.issue,
    hasMore: !state.complete && !state.loading && state.issue === null,
    loadMore: useCallback(() => void load(cursor), [cursor, load]),
    reload: useCallback(() => {
      setState(INITIAL);
      void load(null);
    }, [load]),
    resolveLink,
  };
}

/** 翻页期间平台那边有增删时，相邻两页可能重复。 */
function appendNew(
  items: ConnectorSourceCandidate[],
  page: readonly ConnectorSourceCandidate[],
): ConnectorSourceCandidate[] {
  const known = new Set(items.map((item) => item.remoteId));
  return [...items, ...page.filter((item) => !known.has(item.remoteId))];
}
