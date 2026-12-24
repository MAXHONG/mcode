import type { ReactNode } from "react";
import type { AssistantCard } from "@mcode/shared";
import { TID_ASSISTANT_CARD } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";

/** 等用户处理的卡片。内容长时在里面滚动，按钮一直看得见。 */
export function CardShell({
  kind,
  title,
  children,
  beforeActions,
  footer,
}: {
  kind: AssistantCard["kind"];
  title: string;
  children: ReactNode;
  /** 按钮上面的说明，不跟着内容滚动。 */
  beforeActions?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-card-border bg-card",
        CARD_FOCUS_CLASS,
      )}
      data-testid={TID_ASSISTANT_CARD}
      data-kind={kind}
    >
      <h3 className="shrink-0 px-3 pt-2.5 text-ui-base font-medium text-foreground">{title}</h3>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pt-1.5 pb-3">
        {children}
      </div>
      {footer ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-2">
          {beforeActions}
          <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>
        </div>
      ) : null}
    </section>
  );
}
