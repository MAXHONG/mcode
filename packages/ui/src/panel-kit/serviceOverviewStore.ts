import { useSyncExternalStore } from "react";
import type {
  ServiceOverviewSource,
  ServiceOverviewState,
  ServiceOverviewStore,
} from "./contract.js";
import { subscribeServiceChanges } from "./serviceChanges.js";

const LOADING = { status: "loading", overview: null, issue: null } as const;
const UNAVAILABLE = { status: "unavailable", overview: null, issue: null } as const;

/** 几处界面共用一份读取，避免同一条广播触发多次请求。 */
export function createServiceOverviewStore<Overview, Code>(
  source: ServiceOverviewSource<Overview, Code>,
): ServiceOverviewStore<Overview, Code> {
  let state: ServiceOverviewState<Overview, Code> = LOADING;
  let serial = 0;
  let disconnect: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const setState = (next: ServiceOverviewState<Overview, Code>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    const request = ++serial;
    try {
      const overview = await source.read();
      if (request === serial) setState({ status: "ready", overview, issue: null });
    } catch (error) {
      if (request !== serial) return;
      if (source.isUnavailable(error)) {
        setState(UNAVAILABLE);
        return;
      }
      const issue = source.report(error);
      // 已有内容时保留旧内容，下一次广播会再读。
      if (state.status !== "ready") setState({ status: "failed", overview: null, issue });
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!disconnect) {
        void refresh();
        disconnect = subscribeServiceChanges(source.broadcast, source.channel, () => {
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

const subscribeNothing = () => () => {};
const readUnavailable = () => UNAVAILABLE;

/** store 为 null 表示当前连接没有这个服务。 */
export function useServiceOverviewState<Overview, Code>(
  store: ServiceOverviewStore<Overview, Code> | null,
): ServiceOverviewState<Overview, Code> {
  return useSyncExternalStore<ServiceOverviewState<Overview, Code>>(
    store?.subscribe ?? subscribeNothing,
    store?.getState ?? readUnavailable,
    readUnavailable,
  );
}
