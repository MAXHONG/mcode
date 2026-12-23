import type { FocusOrigin } from "./contract.js";

/** 区域里用来接住焦点的控件，例如账号的“更多操作”。 */
const FALLBACK_SELECTOR = "[data-focus-fallback]:not(:disabled)";
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

/**
 * 记下现在的焦点，要在打开弹窗或执行操作之前调用。
 * 从菜单里打开时，菜单项马上会消失，记的是打开菜单的按钮（Radix 用 aria-labelledby 指向它）。
 */
export function captureFocusOrigin(): FocusOrigin | null {
  const focused = document.activeElement;
  const menu = focused?.closest('[role="menu"]');
  const element = menu
    ? document.getElementById(menu.getAttribute("aria-labelledby") ?? "")
    : focused;
  if (!(element instanceof HTMLElement) || element === document.body) return null;
  const regions: Element[] = [];
  // 弹窗会自己接住里面丢掉的焦点，不能退到被它盖住的页面上。
  if (!element.closest(DIALOG_SELECTOR))
    for (let node = element.parentElement; node; node = node.parentElement)
      if (node.querySelector(FALLBACK_SELECTOR)) regions.push(node);
  return { element, regions };
}

/** 焦点已经在别处时不动它，避免抢走用户或后续步骤刚设好的焦点。 */
export function returnFocus(origin: FocusOrigin | null): void {
  const current = document.activeElement;
  if (!origin || (current && current !== document.body)) return;
  const { element, regions } = origin;
  if (element.isConnected && !element.matches(":disabled")) {
    element.focus({ preventScroll: true });
    if (document.activeElement === element) return;
  }
  regions
    .find((region) => region.isConnected)
    ?.querySelector<HTMLElement>(FALLBACK_SELECTOR)
    ?.focus({ preventScroll: true });
}
