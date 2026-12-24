import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from "react";

const EDGE_PX = 16;

type UserScroll = Pick<
  HTMLAttributes<HTMLElement>,
  "onWheel" | "onTouchMove" | "onPointerDown" | "onKeyDown"
>;

/**
 * 来了新的一条，就让它的开头露出来；用户自己滚过、点过以后不再动。
 *
 * 不靠 scroll 事件判断用户有没有往上翻：底部的卡片一变高，浏览器会自己把位置往回收，看着和往上翻一样，
 * 结果出来时就停在半路。
 */
export function useLatestInView(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  /** 最新一条的编号，内容换了就要变；元素上写着 data-entry。 */
  latest: { key: string; at: number } | null,
): UserScroll {
  const settled = useRef(false);
  const latestKey = latest?.key ?? null;
  const latestAt = latest?.at ?? 0;
  const align = useRef(() => {});
  align.current = () => {
    const view = scroller.current;
    if (!view || settled.current) return;
    const entry = latestKey
      ? view.querySelector<HTMLElement>(`[data-entry="${CSS.escape(latestKey)}"]`)
      : null;
    const bottom = view.scrollHeight - view.clientHeight;
    const start = entry
      ? view.scrollTop + entry.getBoundingClientRect().top - view.getBoundingClientRect().top
      : bottom;
    view.scrollTop = Math.min(bottom, start - EDGE_PX);
  };

  useLayoutEffect(() => {
    settled.current = false;
    align.current();
  }, [latestKey, latestAt]);
  // 表格读好、窗口变窄、底部的卡片换了，都会改变高度。
  useEffect(() => {
    const view = scroller.current;
    const inner = content.current;
    if (!view || !inner) return;
    const observer = new ResizeObserver(() => align.current());
    observer.observe(inner);
    observer.observe(view);
    return () => observer.disconnect();
  }, [content, scroller]);

  const settle = () => {
    settled.current = true;
  };
  return { onWheel: settle, onTouchMove: settle, onPointerDown: settle, onKeyDown: settle };
}
