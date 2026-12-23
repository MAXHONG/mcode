import { useRef, useState } from "react";
import { flushSync } from "react-dom";

/** 新加的一条还没有编号，用这个代替。 */
export const NEW_SITE = "new";

/** 正在填写哪一条网址。表单收起后焦点回到打开它的按钮（用 data-edits-site 包着），键盘不用从头走一遍。 */
export function useSiteEditing() {
  const containerRef = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const close = () => {
    const closed = editing;
    flushSync(() => setEditing(null));
    containerRef.current
      ?.querySelector<HTMLElement>(`[data-edits-site="${closed}"] button`)
      ?.focus();
  };
  return { containerRef, editing, edit: setEditing, close };
}
