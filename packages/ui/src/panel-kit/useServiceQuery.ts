import { useCallback, useEffect, useRef, useState } from "react";
import type { ServiceQuery, ServiceQueryOptions } from "./contract.js";
import { subscribeServiceChanges } from "./serviceChanges.js";

type Loader<T> = () => Promise<T>;

interface QueryState<T, Code> {
  load: Loader<T> | null;
  data: T | null;
  issue: Code | null;
}

/**
 * 读取一份内容，并在收到广播后重读。`load` 换了就是换了条件，要用 useMemo 固定。
 * 只采用最后一次请求的结果，较早的响应晚到也不会盖住新内容。
 */
export function useServiceQuery<T, Code>(
  load: Loader<T> | null,
  options: ServiceQueryOptions<Code>,
): ServiceQuery<T, Code> {
  const { broadcast, channel, active, keepPrevious = false, repeatMs } = options;
  const [state, setState] = useState<QueryState<T, Code>>({ load: null, data: null, issue: null });
  const serial = useRef(0);
  const currentLoad = useRef(load);
  currentLoad.current = load;
  const report = useRef(options.report);
  report.current = options.report;

  /** 还在路上的结果都不要了。 */
  const discardPending = useCallback(() => {
    serial.current++;
  }, []);

  const refresh = useCallback(async () => {
    // 旧条件的调用方晚到的刷新不能顶掉新条件的读取。
    if (!load || currentLoad.current !== load) return;
    const request = ++serial.current;
    try {
      const data = await load();
      if (request === serial.current) setState({ load, data, issue: null });
    } catch (error) {
      if (request !== serial.current) return;
      const issue = report.current(error);
      setState((previous) => ({
        load,
        data: previous.load === load || keepPrevious ? previous.data : null,
        issue,
      }));
    }
  }, [keepPrevious, load]);

  const accept = useCallback(
    (data: T) => {
      // 保存期间已经切到别的内容时，不能把旧结果放回来。
      if (currentLoad.current !== load) return;
      discardPending();
      setState({ load, data, issue: null });
    },
    [discardPending, load],
  );

  useEffect(() => {
    if (!active || !load) return;
    void refresh();
    const unsubscribe = broadcast
      ? subscribeServiceChanges(broadcast, channel, () => void refresh())
      : undefined;
    const timer = repeatMs
      ? setInterval(() => {
          if (document.visibilityState === "visible") void refresh();
        }, repeatMs)
      : undefined;
    return () => {
      discardPending();
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [active, broadcast, channel, discardPending, load, refresh, repeatMs]);

  const current = load !== null && state.load === load;
  return {
    data: load !== null && (current || keepPrevious) ? state.data : null,
    loading: load !== null && !current,
    issue: current ? state.issue : null,
    refresh,
    accept,
  };
}
