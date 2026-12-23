import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  LIBRARY_BROADCAST_CHANNEL,
  type IBroadcastService,
  type ILibraryService,
} from "@mcode/services";
import type { LibraryIssueCode, LibraryOverview } from "@mcode/shared";
import type { LibraryComposerAvailability } from "./contract.js";
import { isLibraryChannelUnavailable, reportLibraryFailure } from "./libraryErrors.js";
import { subscribeLibraryChanges } from "./libraryRefresh.js";
import { useLibraryServices } from "./useLibraryServices.js";

export type LibraryOverviewState =
  | { status: "loading"; overview: null; issue: null }
  | { status: "ready"; overview: LibraryOverview; issue: null }
  | { status: "failed"; overview: null; issue: LibraryIssueCode }
  | { status: "unavailable"; overview: null; issue: null };

const LOADING: LibraryOverviewState = { status: "loading", overview: null, issue: null };
const UNAVAILABLE: LibraryOverviewState = { status: "unavailable", overview: null, issue: null };

interface LibraryOverviewStore {
  subscribe(listener: () => void): () => void;
  getState(): LibraryOverviewState;
  refresh(): Promise<void>;
  accept(overview: LibraryOverview): void;
}

/** 页面和每个输入框都要看概况；共用一份读取，避免同一条广播触发多次请求。 */
function createOverviewStore(
  service: ILibraryService,
  broadcast: IBroadcastService,
): LibraryOverviewStore {
  let state = LOADING;
  let serial = 0;
  let disconnect: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const setState = (next: LibraryOverviewState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    const request = ++serial;
    try {
      const overview = await service.getOverview();
      if (request === serial) setState({ status: "ready", overview, issue: null });
    } catch (error) {
      if (request !== serial) return;
      if (isLibraryChannelUnavailable(error)) {
        setState(UNAVAILABLE);
        return;
      }
      const issue = reportLibraryFailure("overview", error);
      // 已有内容时保留旧内容，下一次广播会再读。
      if (state.status !== "ready") setState({ status: "failed", overview: null, issue });
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!disconnect) {
        void refresh();
        disconnect = subscribeLibraryChanges(broadcast, LIBRARY_BROADCAST_CHANNEL, () => {
          if (state.status !== "unavailable") void refresh();
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        serial++;
        disconnect?.();
        disconnect = null;
      };
    },
    getState: () => state,
    refresh,
    accept(overview) {
      serial++;
      setState({ status: "ready", overview, issue: null });
    },
  };
}

const storesByService = new WeakMap<ILibraryService, LibraryOverviewStore>();

function overviewStoreOf(
  service: ILibraryService,
  broadcast: IBroadcastService,
): LibraryOverviewStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createOverviewStore(service, broadcast);
    storesByService.set(service, store);
  }
  return store;
}

const subscribeNothing = () => () => {};
const readUnavailable = () => UNAVAILABLE;

export function useLibraryOverview() {
  const { library, broadcast } = useLibraryServices();
  const store = library && broadcast ? overviewStoreOf(library, broadcast) : null;
  const state = useSyncExternalStore(
    store?.subscribe ?? subscribeNothing,
    store?.getState ?? readUnavailable,
    readUnavailable,
  );
  const refresh = useCallback(async () => store?.refresh(), [store]);
  const accept = useCallback((overview: LibraryOverview) => store?.accept(overview), [store]);
  return { state, refresh, accept };
}

/** 读不到概况的连接（没有服务、手机远控、读取失败）一律不显示开关。 */
export function useLibraryComposerAvailability(): LibraryComposerAvailability {
  const { state } = useLibraryOverview();
  const documents = state.overview?.counts.total ?? 0;
  const hasModel = Boolean(state.overview?.settings.readerModel);
  return useMemo(() => {
    if (documents === 0) return { state: "unavailable" };
    return { state: hasModel ? "ready" : "needs-model", documents };
  }, [documents, hasModel]);
}
