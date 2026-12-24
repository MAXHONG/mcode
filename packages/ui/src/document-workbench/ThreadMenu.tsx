import { useMemo, useState } from "react";
import { HistoryIcon, Trash2Icon } from "lucide-react";
import { DOCUMENT_ASSISTANT_BROADCAST_CHANNEL } from "@mcode/services";
import type { AssistantThreadSummary } from "@mcode/shared";
import { TID_ASSISTANT_HISTORY, TID_ASSISTANT_THREAD, testId } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import {
  PanelChip,
  PanelIconButton,
  useServiceQuery,
  type ServiceQuery,
} from "@/panel-kit/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import {
  reportWorkbenchFailure,
  useWorkbenchErrorToast,
  type WorkbenchFailure,
} from "./workbenchErrors.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { useWorkbenchText } from "./workbenchText.js";

const MAX_THREADS = 50;

export type ThreadList = ServiceQuery<AssistantThreadSummary[], WorkbenchFailure>;

export function useThreadList(): ThreadList {
  const { assistant, broadcast } = useWorkbenchServices();
  const load = useMemo(
    () => (assistant ? () => assistant.listThreads({ limit: MAX_THREADS }) : null),
    [assistant],
  );
  return useServiceQuery<AssistantThreadSummary[], WorkbenchFailure>(load, {
    broadcast,
    channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
    active: true,
    report: (error) => reportWorkbenchFailure("list-threads", error),
  });
}

/** 以前的对话。别的对话在等用户时，按钮上写出来。 */
export function ThreadMenu({
  threads,
  currentId,
  onSelect,
}: {
  threads: ThreadList;
  currentId: string | null;
  onSelect(threadId: string | null): void;
}) {
  const { intl } = useMcodeIntl();
  const { text, count, moment, title } = useWorkbenchText();
  const { assistant } = useWorkbenchServices();
  const requestConfirmation = useConfirmDialog();
  const showError = useWorkbenchErrorToast();
  const [open, setOpen] = useState(false);
  const items = threads.data ?? [];
  const waiting = items.filter(({ id, state }) => id !== currentId && state === "waiting").length;
  const label =
    waiting > 0 ? text("history.waiting", { count: count(waiting) }) : text("history.open");

  const remove = async (thread: AssistantThreadSummary) => {
    setOpen(false);
    const confirmed = await requestConfirmation({
      title: text("history.removeTitle", { title: title(thread.title) }),
      description: text("history.removeDescription"),
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (!confirmed || !assistant) return;
    try {
      await assistant.removeThread({ threadId: thread.id });
      if (thread.id === currentId) onSelect(null);
    } catch (error) {
      showError("remove-thread", error);
    }
    await threads.refresh();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={waiting > 0 ? "default" : "icon-md"}
          className="text-foreground-subtle"
          aria-label={label}
          title={label}
          data-testid={TID_ASSISTANT_HISTORY}
        >
          <HistoryIcon className="size-4" aria-hidden="true" />
          {waiting > 0 ? <PanelChip tone="warning">{count(waiting)}</PanelChip> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-96 w-72 flex-col gap-1 overflow-y-auto p-1.5"
      >
        {items.length === 0 ? (
          <p className="px-2 py-3 text-center text-ui-sm text-foreground-subtle">
            {threads.loading ? intl.formatMessage({ id: "common.loading" }) : text("history.empty")}
          </p>
        ) : (
          <ul
            className={cn("flex flex-col gap-0.5", CARD_FOCUS_CLASS)}
            aria-label={text("history.open")}
          >
            {items.map((thread) => (
              <li
                key={thread.id}
                className={cn(
                  "group flex items-center gap-1 rounded-lg pr-1 hover:bg-hover",
                  thread.id === currentId && "bg-selected",
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left"
                  aria-current={thread.id === currentId ? "true" : undefined}
                  data-testid={testId(TID_ASSISTANT_THREAD, thread.id)}
                  onClick={() => {
                    setOpen(false);
                    onSelect(thread.id);
                  }}
                >
                  <span className="w-full truncate text-ui-base text-foreground">
                    {thread.title}
                  </span>
                  <span className="flex w-full min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtle">
                    {/* 第一句话多半都是“总结这份文档”，靠它才分得清是哪一段。 */}
                    {thread.document ? (
                      <span className="min-w-0 truncate" title={thread.document}>
                        {title(thread.document)}
                      </span>
                    ) : null}
                    <span className="shrink-0">{moment(thread.updatedAt)}</span>
                    {thread.state && thread.state !== "done" ? (
                      <PanelChip tone={thread.state === "waiting" ? "warning" : "neutral"}>
                        {text(`history.state.${thread.state}`)}
                      </PanelChip>
                    ) : null}
                  </span>
                </button>
                <PanelIconButton
                  label={text("history.remove", { title: title(thread.title) })}
                  icon={Trash2Icon}
                  iconClassName="size-3.5"
                  onClick={() => void remove(thread)}
                />
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
