import type { ReactNode } from "react";

/** 弹窗里会变长的部分：标题和按钮固定，中间滚动。 */
export function DialogScroll({ children }: { children: ReactNode }) {
  return (
    <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-0.5">
      {children}
    </div>
  );
}
