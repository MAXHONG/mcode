import {
  useCallback,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";

/**
 * 切到别的页面时资料库页会卸载；标签、当前对话和没写完的问题留在这里，回来时接着用。
 * 以这里的值为准而不是组件状态：发送问题期间离开，结果回来时照样能更新。
 */
const remembered = new Map<string, unknown>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRememberedState<T>(
  key: "tab" | "conversation" | "document" | "question-drafts" | "handled-target",
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  // 快照要稳定，初始值只取第一次的。
  const [fallback] = useState(() => initial);
  const read = useCallback(
    () => (remembered.has(key) ? (remembered.get(key) as T) : fallback),
    [fallback, key],
  );
  const value = useSyncExternalStore(subscribe, read, read);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(
    (action) => {
      const previous = read();
      const next = typeof action === "function" ? (action as (previous: T) => T)(previous) : action;
      if (Object.is(previous, next)) return;
      remembered.set(key, next);
      for (const listener of [...listeners]) listener();
    },
    [key, read],
  );
  return [value, setValue];
}
