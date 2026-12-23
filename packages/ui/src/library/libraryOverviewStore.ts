import { useCallback, useMemo } from "react";
import {
  LIBRARY_BROADCAST_CHANNEL,
  type IBroadcastService,
  type ILibraryService,
} from "@mcode/services";
import type { LibraryIssueCode, LibraryOverview } from "@mcode/shared";
import {
  createServiceOverviewStore,
  useServiceOverviewState,
  type ServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import type { LibraryComposerAvailability } from "./contract.js";
import { isLibraryChannelUnavailable, reportLibraryFailure } from "./libraryErrors.js";
import { useLibraryServices } from "./useLibraryServices.js";

export type LibraryOverviewState = ServiceOverviewState<LibraryOverview, LibraryIssueCode>;

type LibraryOverviewStore = ServiceOverviewStore<LibraryOverview, LibraryIssueCode>;

const storesByService = new WeakMap<ILibraryService, LibraryOverviewStore>();

function overviewStoreOf(
  service: ILibraryService,
  broadcast: IBroadcastService,
): LibraryOverviewStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createServiceOverviewStore({
      broadcast,
      channel: LIBRARY_BROADCAST_CHANNEL,
      read: () => service.getOverview(),
      isUnavailable: isLibraryChannelUnavailable,
      report: (error) => reportLibraryFailure("overview", error),
    });
    storesByService.set(service, store);
  }
  return store;
}

export function useLibraryOverview() {
  const { library, broadcast } = useLibraryServices();
  const store = library && broadcast ? overviewStoreOf(library, broadcast) : null;
  const state = useServiceOverviewState(store);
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
