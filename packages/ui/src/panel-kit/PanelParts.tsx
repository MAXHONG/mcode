import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import type { PanelTone } from "./contract.js";

const TONE_CLASS: Record<PanelTone, string> = {
  // 次要文字的颜色在深色主题的卡片上对比度不够 4.5。
  neutral: "bg-tag text-foreground",
  progress: "bg-progress-surface text-progress-surface-foreground",
  warning: "bg-warning-surface text-warning-surface-foreground",
  danger: "bg-destructive-surface text-destructive-surface-foreground",
};

export function PanelChip({
  tone = "neutral",
  children,
}: {
  tone?: PanelTone;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "max-w-full shrink-0 truncate rounded-md px-1.5 text-ui-xs leading-5",
        TONE_CLASS[tone],
      )}
    >
      {children}
    </span>
  );
}

/** 一段需要用户留意的说明，右侧可放一个处理按钮。 */
export function PanelNotice({
  tone,
  children,
  action,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  tone: PanelTone;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3 py-2 text-ui-sm",
        tone === "neutral" ? "bg-surface text-foreground" : TONE_CLASS[tone],
        className,
      )}
      {...props}
    >
      <div className="min-w-40 flex-1 break-words">{children}</div>
      {action}
    </div>
  );
}

/** 只有图标的操作；提示和无障碍名称用同一句话。 */
export function PanelIconButton({
  label,
  icon: Icon,
  iconClassName,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "aria-label" | "size"> & {
  label: string;
  icon: LucideIcon;
  iconClassName?: string;
}) {
  return (
    <ControlHintTooltip title={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon-md"
        aria-label={label}
        className={cn("text-foreground-subtle", className)}
        {...props}
      >
        <Icon className={cn("size-4", iconClassName)} aria-hidden="true" />
      </Button>
    </ControlHintTooltip>
  );
}

export function PanelEmpty({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <Icon className="size-6 text-foreground-subtlest" aria-hidden="true" />
      <div className="text-ui-base font-medium text-foreground">{title}</div>
      {description ? (
        <p className="max-w-md text-ui-sm text-foreground-subtle">{description}</p>
      ) : null}
      {children}
    </div>
  );
}
