import type { ReactNode } from "react";

/** 弹窗里会变长的部分：标题和按钮固定，中间滚动。 */
export function DialogScroll({ children }: { children: ReactNode }) {
  return (
    <div
      tabIndex={-1}
      data-slot="dialog-scroll"
      className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-0.5 outline-none"
    >
      {children}
    </div>
  );
}

/** 焦点放在滚动区上，空格和方向键就能往下翻。返回是否找到。 */
export function focusDialogScroll(dialog: EventTarget | null): boolean {
  const scroll =
    dialog instanceof HTMLElement
      ? dialog.querySelector<HTMLElement>('[data-slot="dialog-scroll"]')
      : null;
  scroll?.focus({ preventScroll: true });
  return scroll !== null;
}
