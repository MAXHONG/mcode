import {
  useCallback,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";

/**
 * 切到别的页面时主视图会卸载；标签、选中项和没写完的内容留在这里，回来时接着用。
 * 只在内存里：里面可能有人名和正文，不能写进 localStorage。以这里的值为准而不是组件状态，
 * 等待结果期间离开，结果回来时照样能更新。
 */
export function createPageMemory<Shape extends object>() {
  const remembered = new Map<keyof Shape, unknown>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return function useRemembered<Key extends keyof Shape>(
    key: Key,
    initial: Shape[Key],
  ): [Shape[Key], Dispatch<SetStateAction<Shape[Key]>>] {
    // 快照要稳定，初始值只取第一次的。
    const [fallback] = useState(() => initial);
    const read = useCallback(
      () => (remembered.has(key) ? (remembered.get(key) as Shape[Key]) : fallback),
      [fallback, key],
    );
    const value = useSyncExternalStore(subscribe, read, read);
    const setValue = useCallback<Dispatch<SetStateAction<Shape[Key]>>>(
      (action) => {
        const previous = read();
        const next =
          typeof action === "function"
            ? (action as (previous: Shape[Key]) => Shape[Key])(previous)
            : action;
        if (Object.is(previous, next)) return;
        remembered.set(key, next);
        for (const listener of listeners) listener();
      },
      [key, read],
    );
    return [value, setValue];
  };
}
