import type { LibraryOverview } from "@mcode/shared";
import { TID_LIBRARY_QUEUE, TID_LIBRARY_QUEUE_ACTION } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { libraryIssueText } from "./libraryErrors.js";

/** 整理进度。暂停时写明原因；和模型有关的原因可以直接去换模型。没有选模型时，说明为什么只有标题。 */
export function LibraryQueueBanner({
  overview,
  onOpenModels,
}: {
  overview: LibraryOverview;
  onOpenModels: () => void;
}) {
  const { intl } = useMcodeIntl();
  const { queue, counts } = overview;
  const empty = counts.queued + counts.reading === 0;
  if (empty && counts.listed > 0 && overview.settings.readerModel === null) {
    return (
      <PanelNotice
        tone="neutral"
        className="mx-3 mb-2 shrink-0"
        data-testid={TID_LIBRARY_QUEUE}
        data-state="no-model"
        action={
          <Button
            type="button"
            variant="outline"
            data-testid={TID_LIBRARY_QUEUE_ACTION}
            onClick={onOpenModels}
          >
            {intl.formatMessage({ id: "library.model.choose" })}
          </Button>
        }
      >
        {intl.formatMessage({ id: "library.queue.noModel" }, { count: counts.listed })}
      </PanelNotice>
    );
  }
  if (queue.state === "idle" || empty) return null;
  const waiting = intl.formatMessage({ id: "library.queue.waiting" }, { count: counts.queued });

  if (queue.state === "paused") {
    const reason = queue.pauseReason ?? "internal";
    return (
      <PanelNotice
        tone="warning"
        className="mx-3 mb-2 shrink-0"
        data-testid={TID_LIBRARY_QUEUE}
        data-state="paused"
        role="status"
        action={
          reason.startsWith("model-") ? (
            <Button
              type="button"
              variant="outline"
              data-testid={TID_LIBRARY_QUEUE_ACTION}
              onClick={onOpenModels}
            >
              {intl.formatMessage({
                id:
                  reason === "model-not-selected" ? "library.model.choose" : "library.model.change",
              })}
            </Button>
          ) : null
        }
      >
        <p>
          <span className="font-medium">{intl.formatMessage({ id: "library.queue.paused" })}</span>
          {" · "}
          {waiting}
        </p>
        <p>{libraryIssueText(intl, reason)}</p>
      </PanelNotice>
    );
  }

  const { current } = queue;
  return (
    <PanelNotice
      tone="progress"
      className="mx-3 mb-2 shrink-0"
      data-testid={TID_LIBRARY_QUEUE}
      data-state="running"
    >
      <div className="flex flex-col gap-1.5">
        {/* 只播报文档名的变化；块数每几秒变一次，不逐次朗读。 */}
        <div className="flex min-w-0 gap-1.5">
          <span className="min-w-0 truncate" role="status">
            {current
              ? intl.formatMessage({ id: "library.queue.reading" }, { title: current.title })
              : intl.formatMessage({ id: "library.queue.starting" })}
          </span>
          {current && current.total > 0 ? (
            <span className="shrink-0 tabular-nums">
              {current.done}/{current.total}
            </span>
          ) : null}
        </div>
        {current && current.total > 0 ? (
          <Progress
            value={(current.done / current.total) * 100}
            indicatorClassName="bg-progress-surface-foreground"
            aria-label={intl.formatMessage({ id: "library.status.reading" })}
          />
        ) : null}
        {counts.queued > 0 ? <span>{waiting}</span> : null}
      </div>
    </PanelNotice>
  );
}
