import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

/** 切到别的页面时资料库页会卸载；标签、当前对话和没写完的问题留在这里，回来时接着用。 */
const remembered = new Map<string, unknown>();

export function useRememberedState<T>(
  key: "tab" | "conversation" | "document" | "question-drafts" | "handled-target",
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() =>
    remembered.has(key) ? (remembered.get(key) as T) : initial,
  );
  useEffect(() => {
    remembered.set(key, value);
  }, [key, value]);
  return [value, setValue];
}
