import { useEffect, useRef, type RefObject } from "react";

/** 有焦点的按钮被移除、藏起来或停用了，键盘用户要从头按 Tab。 */
function isFocusLost(): boolean {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.getClientRects().length === 0;
}

/**
 * 左边列表、右边详情。选中的换了以后如果焦点跟着丢了，接到该接着看的地方：打开时是详情，
 * 关掉时是原来那一行。用户已经把焦点放到别处时不动。列表里的按钮要带 data-item-id。
 */
export function useSelectionFocus(selectedId: string | null): {
  list: RefObject<HTMLDivElement | null>;
  detail: RefObject<HTMLDivElement | null>;
  /** 处理完就要从列表里消失的那一行，和关掉详情后代替它接住焦点的那一行。 */
  leaving: RefObject<{ id: string; next: string | null } | null>;
} {
  const list = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const leaving = useRef<{ id: string; next: string | null } | null>(null);
  const shown = useRef(selectedId);
  useEffect(() => {
    if (shown.current === selectedId) return;
    const left = shown.current;
    const row = leaving.current?.id === left ? leaving.current?.next : left;
    shown.current = selectedId;
    if (!isFocusLost()) return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-item-id]") ?? [])];
    const target = selectedId
      ? detail.current
      : (rows.find((element) => element.dataset.itemId === row) ?? rows[0] ?? list.current);
    target?.focus({ preventScroll: selectedId !== null });
  }, [selectedId]);
  return { list, detail, leaving };
}
