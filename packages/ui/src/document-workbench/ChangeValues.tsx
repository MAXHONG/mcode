import { useState } from "react";
import { ArrowRightIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { ROW_FOCUS_CLASS } from "./cardFocus.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 两边都短时写在一行里。 */
const INLINE_CHARS = 24;
/** 比这更长的先收起来。 */
const LONG_CHARS = 120;

/** 一处的改前和改后，都是文档里的原文。null 表示没有这一边：新加的没有改前，删掉的、还没写的没有改后。 */
export function ChangeValues({
  before,
  after,
  removed,
  later = false,
}: {
  before: string | null;
  after: string | null;
  /** 这一处是删除。 */
  removed: boolean;
  /** 开始以后才想写什么。 */
  later?: boolean;
}) {
  const { text } = useWorkbenchText();
  const [expanded, setExpanded] = useState(false);
  if (before === null && after === null) return null;

  const inline = [before, after].every(
    (value) => value === null || (value.length <= INLINE_CHARS && !value.includes("\n")),
  );
  if (inline && before !== null && after !== null) {
    return (
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-ui-sm break-words text-foreground">
        <span className="sr-only">{text("change.before")}</span>
        <span className="min-w-0 break-all text-foreground-subtle">
          {before || text("change.empty")}
        </span>
        <ArrowRightIcon className="size-3 shrink-0 text-foreground-subtle" aria-hidden="true" />
        <span className="sr-only">{text("change.after")}</span>
        <span className="min-w-0 font-medium break-all">{after || text("change.empty")}</span>
      </p>
    );
  }

  const long = [before, after].some((value) => (value?.length ?? 0) > LONG_CHARS);
  const line = (label: string, value: string, strong: boolean) => (
    <div className="flex min-w-0 gap-2 text-ui-sm">
      <dt className="shrink-0 text-foreground-subtle">{label}</dt>
      <dd
        className={cn(
          "min-w-0 flex-1 break-words whitespace-pre-wrap",
          strong ? "text-foreground" : "text-foreground-subtle",
          long && !expanded && "line-clamp-3",
        )}
      >
        {value || text("change.empty")}
      </dd>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <dl className="flex w-full min-w-0 flex-col gap-1">
        {before === null
          ? null
          : line(
              text(
                after !== null ? "change.before" : removed ? "change.removed" : "change.unchanged",
              ),
              before,
              after === null,
            )}
        {after === null
          ? later && line(text("change.after"), text("change.later"), false)
          : line(text(before === null ? "change.added" : "change.after"), after, true)}
      </dl>
      {long ? (
        <button
          type="button"
          aria-expanded={expanded}
          className={cn(
            "rounded-sm text-ui-sm text-foreground-subtle underline underline-offset-2 hover:text-foreground",
            ROW_FOCUS_CLASS,
          )}
          onClick={() => setExpanded(!expanded)}
        >
          {text(expanded ? "change.collapse" : "change.expand")}
        </button>
      ) : null}
    </div>
  );
}
