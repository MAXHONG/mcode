import type { ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";
import { Spinner } from "@/components/ui/spinner.js";

/** 转圈加一句说明。转圈自带的“加载中”会盖过真正的说明，因此只让读屏念文字。 */
export function WaitingText({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      role="status"
      className={cn("flex items-center gap-2 text-ui-base text-foreground-subtle", className)}
    >
      <Spinner aria-hidden="true" role={undefined} />
      {children}
    </div>
  );
}
