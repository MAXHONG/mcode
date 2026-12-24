import { useLayoutEffect, useState, type RefObject } from "react";
import type { SidePaneFullViewTier } from "@/side-pane-full-view/contract.js";
import { resolveSidePaneFullViewTier } from "@/side-pane-full-view/index.js";

/**
 * 工作台现在是哪一档宽度。按窗口减去侧栏和留白算最终宽度，不量面板自己：侧栏收起、展开有动画，
 * 照着动画里的宽度分档，会话会先缩成圆按钮再跳回去。
 */
export function useWorkbenchTier({
  shellRef,
  reservedPx,
  enabled,
}: {
  shellRef: RefObject<HTMLElement | null>;
  reservedPx: number;
  enabled: boolean;
}): SidePaneFullViewTier {
  const [tier, setTier] = useState<SidePaneFullViewTier>("medium");
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!enabled || !shell) return;
    const measure = () =>
      setTier(resolveSidePaneFullViewTier(shell.getBoundingClientRect().width - reservedPx));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [enabled, reservedPx, shellRef]);
  return tier;
}
