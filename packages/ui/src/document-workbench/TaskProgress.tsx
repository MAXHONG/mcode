import { SquareIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_PROGRESS, TID_ASSISTANT_STOP } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import { Spinner } from "@/components/ui/spinner.js";
import { AgreedPlan } from "./AgreedPlan.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { readingProgress } from "./coverageText.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 模型没有响应时后面会重试好几分钟，这么久没有变化就说一声，免得看着像卡住了。 */
const QUIET_MS = 60_000;

/** 正在读、正在改或正在退回。 */
export function TaskProgress({
  task,
  pending,
  onStop,
}: {
  task: AssistantTask;
  pending: boolean;
  onStop(): void;
}) {
  const workbench = useWorkbenchText();
  const { text, count, counted, documentTitle, spot } = workbench;
  const { done, skipped, planned, current, minutesLeft } = task.progress;
  const hasCount = task.state === "running" && planned > 0;
  const phase = task.undoing ? "undoing" : task.state === "running" ? "running" : "reading";
  const reading =
    phase === "reading" && task.documents.find(({ number }) => number === current?.document);
  const read = reading ? readingProgress(reading.coverage, workbench) : null;
  const fraction = hasCount
    ? (done + skipped) / planned
    : read?.total
      ? read.done / read.total
      : null;
  const isQuiet = useQuiet(JSON.stringify([task.id, phase, done, skipped, planned, current, read]));
  const headline = task.stopping
    ? text("progress.stopping")
    : hasCount
      ? text(`progress.${phase}Count`, { done: count(done), planned: count(planned) })
      : current
        ? text(`progress.${phase}Document`, {
            title: documentTitle(task.documents, current.document),
          })
        : text(`progress.${phase}`);
  const details = [
    hasCount && skipped > 0 ? counted("progress.skipped", skipped) : null,
    hasCount && current
      ? [documentTitle(task.documents, current.document), current.spot && spot(current.spot)]
          .filter(Boolean)
          .join(" ")
      : null,
    read?.label,
    phase === "reading" && current?.spot ? spot(current.spot) : null,
    task.handledElsewhere ? text("progress.elsewhere") : null,
  ].filter(Boolean);

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-2 overflow-y-auto rounded-xl border border-card-border bg-card px-3 py-2.5",
        CARD_FOCUS_CLASS,
      )}
      data-testid={TID_ASSISTANT_PROGRESS}
      data-phase={phase}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Spinner className="mt-1 size-3.5 shrink-0" role={undefined} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {/* 数字每秒都在变，读屏只报阶段，进度由进度条给出。 */}
          <p
            className="text-ui-base break-words text-foreground tabular-nums"
            aria-hidden={hasCount ? "true" : undefined}
          >
            {headline}
          </p>
          <p className="sr-only" role="status">
            {text(task.stopping ? "progress.stopping" : `progress.${phase}`)}
          </p>
          {details.length > 0 ? (
            <p className="line-clamp-2 text-ui-sm break-words text-foreground-subtle tabular-nums">
              {details.join(" · ")}
            </p>
          ) : null}
          {hasCount && minutesLeft !== null && !task.stopping ? (
            <p className="mt-0.5 text-ui-sm text-foreground-subtle tabular-nums">
              {counted("progress.minutesLeft", minutesLeft)}
            </p>
          ) : null}
          {isQuiet && !task.stopping ? (
            <p className="mt-0.5 text-ui-sm text-foreground-subtle">{text("progress.quiet")}</p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={pending || task.stopping}
          data-testid={TID_ASSISTANT_STOP}
          onClick={onStop}
        >
          <SquareIcon data-icon="inline-start" className="fill-current" aria-hidden="true" />
          {text("progress.stop")}
        </Button>
      </div>
      {fraction === null ? null : (
        <Progress value={fraction * 100} aria-label={text(`progress.${phase}`)} />
      )}
      <AgreedPlan task={task} />
    </div>
  );
}

/** 这一条说的进展有一会儿没变了。 */
function useQuiet(mark: string): boolean {
  const [quietMark, setQuietMark] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQuietMark(mark), QUIET_MS);
    return () => clearTimeout(timer);
  }, [mark]);
  return quietMark === mark;
}
