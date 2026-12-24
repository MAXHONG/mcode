import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  INBOX_BROADCAST_CHANNEL,
  type IBroadcastService,
  type IInboxService,
} from "@mcode/services";
import type { InboxIssue, InboxOverview } from "@mcode/shared";
import {
  createServiceOverviewStore,
  useServiceOverviewState,
  type ServiceOverviewStore,
} from "@/panel-kit/index.js";
import { useHasMessagesCandidate } from "@/connectors/index.js";
import type { InboxEntry } from "./contract.js";
import { isInboxUnavailable, reportInboxFailure } from "./inboxErrors.js";
import { useInboxServices } from "./useInboxServices.js";

const RECHECK_MS = 60_000;

type InboxOverviewStore = ServiceOverviewStore<InboxOverview, InboxIssue>;

const storesByService = new WeakMap<IInboxService, InboxOverviewStore>();

function overviewStoreOf(service: IInboxService, broadcast: IBroadcastService): InboxOverviewStore {
  let store = storesByService.get(service);
  if (!store) {
    store = createServiceOverviewStore({
      broadcast,
      channel: INBOX_BROADCAST_CHANNEL,
      read: () => service.getOverview(),
      isUnavailable: isInboxUnavailable,
      report: (error) => reportInboxFailure("overview", error),
    });
    storesByService.set(service, store);
  }
  return store;
}

function useOverviewStore(): InboxOverviewStore | null {
  const { inbox, broadcast } = useInboxServices();
  return inbox && broadcast ? overviewStoreOf(inbox, broadcast) : null;
}

export function useInboxOverview() {
  const store = useOverviewStore();
  const state = useServiceOverviewState(store);
  const refresh = useCallback(async () => store?.refresh(), [store]);
  const accept = useCallback((overview: InboxOverview) => store?.accept(overview), [store]);
  return { state, refresh, accept };
}

const subscribeNothing = () => () => {};

/**
 * 侧栏入口。连接了能收消息的产品、还没有开启的也显示，打开是开启的引导。读不到概况时不显示，手机连着旧版
 * 电脑就是这种情况。
 * 外壳很大，只在显示与否和数字变了时才重新渲染，因此按数值订阅，不拿整份概况。
 */
export function useInboxEntry(): InboxEntry {
  const store = useOverviewStore();
  const subscribe = store?.subscribe ?? subscribeNothing;
  const read = <T>(pick: (state: ReturnType<InboxOverviewStore["getState"]>) => T, empty: T) =>
    store ? () => pick(store.getState()) : () => empty;

  const status = useSyncExternalStore(
    subscribe,
    read<InboxEntry["state"]>(({ status: current, overview }) => {
      if (current === "loading") return "loading";
      return (overview?.accounts.length ?? 0) > 0 ? "shown" : "hidden";
    }, "hidden"),
  );
  const unread = useSyncExternalStore(
    subscribe,
    read(({ overview }) => (overview?.accounts.length ? overview.counts.attention : 0), 0),
  );
  // 稍后处理的事项到时间后没有广播；没读到概况时也没有别的动静会触发重读。
  const needsCheck = useSyncExternalStore(
    subscribe,
    read((state) => state.status === "failed" || (state.overview?.counts.snoozed ?? 0) > 0, false),
  );
  useEffect(() => {
    if (!needsCheck || !store) return;
    const timer = setInterval(() => void store.refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [needsCheck, store]);
  const canEnable = useHasMessagesCandidate();
  const state = status === "hidden" && canEnable ? "shown" : status;
  return useMemo(() => ({ state, unread }), [state, unread]);
}
