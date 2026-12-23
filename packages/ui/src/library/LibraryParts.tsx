import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { LibraryDocument } from "@mcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { highlightLibraryText, libraryDocumentState, type LibraryTone } from "./libraryFormat.js";

const TONE_CLASS: Record<LibraryTone, string> = {
  neutral: "bg-tag text-foreground-subtle",
  progress: "bg-progress-surface text-progress-surface-foreground",
  warning: "bg-warning-surface text-warning-surface-foreground",
  danger: "bg-destructive-surface text-destructive-surface-foreground",
};

export function LibraryChip({
  tone = "neutral",
  children,
}: {
  tone?: LibraryTone;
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

export function LibraryStatusChip({
  document,
}: {
  document: Pick<LibraryDocument, "status" | "sourceState">;
}) {
  const { intl } = useMcodeIntl();
  const state = libraryDocumentState(document);
  if (!state) return null;
  return <LibraryChip tone={state.tone}>{intl.formatMessage({ id: state.messageId })}</LibraryChip>;
}

/** 一段需要用户留意的说明，右侧可放一个处理按钮。 */
export function LibraryNotice({
  tone,
  children,
  action,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  tone: LibraryTone;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3 py-2 text-ui-sm",
        tone === "neutral" ? "bg-surface text-foreground-subtle" : TONE_CLASS[tone],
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
export function LibraryIconButton({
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

export function LibraryEmpty({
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

export function LibraryHighlight({ text, terms }: { text: string; terms: readonly string[] }) {
  if (terms.length === 0) return text;
  return highlightLibraryText(text, terms).map((part, index) =>
    part.hit ? (
      <mark key={index} className="rounded-sm bg-find-highlight font-medium text-foreground">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
