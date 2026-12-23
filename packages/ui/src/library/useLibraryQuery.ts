import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryIssueCode } from "@mcode/shared";
import { subscribeServiceChanges } from "@/panel-kit/index.js";
import { reportLibraryFailure } from "./libraryErrors.js";
import { useLibraryServices } from "./useLibraryServices.js";

type Loader<T> = () => Promise<T>;

export interface LibraryQuery<T> {
  data: T | null;
  /** 当前条件还没有读到结果。 */
  loading: boolean;
  issue: LibraryIssueCode | null;
  refresh(): Promise<void>;
  /** 写入后服务会返回最新内容，直接采用，并让更早发出的读取作废。 */
  accept(data: T): void;
}

interface QueryState<T> {
  load: Loader<T> | null;
  data: T | null;
  issue: LibraryIssueCode | null;
}

/**
 * 读取一份资料库内容，并在收到广播后重读。`load` 换了就是换了条件，要用 useCallback 固定。
 * 只采用最后一次请求的结果，较早的响应晚到也不会盖住新内容。
 */
export function useLibraryQuery<T>(
  load: Loader<T> | null,
  options: {
    channel: string;
    /** 标签页隐藏时不读，重新显示时再读。 */
    active: boolean;
    /** 换条件时先留着旧内容，避免列表在输入搜索词时闪空。 */
    keepPrevious?: boolean;
  },
): LibraryQuery<T> {
  const { channel, active, keepPrevious = false } = options;
  const { broadcast } = useLibraryServices();
  const [state, setState] = useState<QueryState<T>>({ load: null, data: null, issue: null });
  const serial = useRef(0);
  const currentLoad = useRef(load);
  currentLoad.current = load;

  const dropPending = useCallback(() => {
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
      const issue = reportLibraryFailure("read", error);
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
      dropPending();
      setState({ load, data, issue: null });
    },
    [dropPending, load],
  );

  useEffect(() => {
    if (!active || !load) return;
    void refresh();
    const unsubscribe = broadcast
      ? subscribeServiceChanges(broadcast, channel, () => void refresh())
      : undefined;
    return () => {
      dropPending();
      unsubscribe?.();
    };
  }, [active, broadcast, channel, dropPending, load, refresh]);

  const current = load !== null && state.load === load;
  return {
    data: load !== null && (current || keepPrevious) ? state.data : null,
    loading: load !== null && !current,
    issue: current ? state.issue : null,
    refresh,
    accept,
  };
}
