import { useMemo, useRef, useState } from "react";
import type { AssistantChange, AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_CHANGES, TID_ASSISTANT_UNDO_CHOSEN } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { captureFocusOrigin, returnFocus, type FocusOrigin } from "@/panel-kit/index.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ChangeSearch, useChangeFinder } from "./ChangeFinder.js";
import { ChangeRow, isNotUndone } from "./ChangeRow.js";
import { useAssistantChanges } from "./useAssistantChanges.js";
import type { TaskActions } from "./useTaskActions.js";
import { useWorkbenchText } from "./workbenchText.js";

export type ChangesFilter = "all" | "applied" | "missed";

const succeeded = (change: AssistantChange) =>
  change.state === "undone" || (change.state === "applied" && !isNotUndone(change));

const MATCHES: Record<ChangesFilter, (change: AssistantChange) => boolean> = {
  all: () => true,
  applied: succeeded,
  missed: (change) => !succeeded(change),
};

/** 一次任务的逐处清单，按文档分组。做完的任务可以勾几处只退回这几处。 */
export function ChangesDialog({
  task,
  view,
  actions,
  canUndo,
  onClose,
  onOpenDocument,
}: {
  task: AssistantTask;
  /** 打开时先看哪一类；null 表示没有打开。 */
  view: ChangesFilter | null;
  actions: TaskActions;
  canUndo: boolean;
  onClose(): void;
  onOpenDocument(url: string): void;
}) {
  // 没有固定的打开按钮，弹窗自己不知道焦点该回哪里。
  const origin = useRef<FocusOrigin | null>(null);
  return (
    <Dialog open={view !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
        data-testid={TID_ASSISTANT_CHANGES}
        onOpenAutoFocus={() => {
          origin.current = captureFocusOrigin();
        }}
        onCloseAutoFocus={() => returnFocus(origin.current)}
      >
        <ChangesContent
          task={task}
          initialFilter={view ?? "all"}
          actions={actions}
          canUndo={canUndo}
          onUndo={(changeIds) => {
            // 进度和结果都在会话里，关上才看得到。
            onClose();
            actions.undo(task, "values", changeIds);
          }}
          onOpenDocument={(url) => {
            onClose();
            onOpenDocument(url);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function ChangesContent({
  task,
  initialFilter,
  actions,
  canUndo,
  onUndo,
  onOpenDocument,
}: {
  task: AssistantTask;
  initialFilter: ChangesFilter;
  actions: TaskActions;
  canUndo: boolean;
  onUndo(changeIds: string[]): void;
  onOpenDocument(url: string): void;
}) {
  const { intl } = useMcodeIntl();
  const { text, count, counted, day, title, spot } = useWorkbenchText();
  const requestConfirmation = useConfirmDialog();
  const { data, issue, refresh } = useAssistantChanges({ taskId: task.id });
  const [filter, setFilter] = useState(initialFilter);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const changes = useMemo(() => (data ?? []).filter(MATCHES[filter]), [data, filter]);
  const finder = useChangeFinder(changes);
  const { found, visible, severalGrids } = finder;
  const expiresAt = task.result?.undo.expiresAt ?? null;
  const choosable = canUndo && (data ?? []).some(({ undoable }) => undoable);
  const chosen = (data ?? []).flatMap(({ id, undoable }) =>
    undoable && ticked.has(id) ? [id] : [],
  );

  const clear = async () => {
    const confirmed = await requestConfirmation({
      title: text("changes.clearTitle"),
      description: text("changes.clearDescription"),
      confirmLabel: text("changes.clear"),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (confirmed) actions.clearOriginals(task);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{text("changes.title")}</DialogTitle>
        <DialogDescription>
          {text(choosable ? "changes.descriptionUndo" : "changes.description")}
        </DialogDescription>
      </DialogHeader>
      <Tabs value={filter} onValueChange={(value) => setFilter(value as ChangesFilter)}>
        <TabsList aria-label={text("changes.title")}>
          {(["all", "applied", "missed"] as const).map((value) => (
            <TabsTrigger key={value} value={value}>
              {text(`changes.filter.${value}`, {
                count: count((data ?? []).filter(MATCHES[value]).length),
              })}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {finder.canSearch ? (
        <ChangeSearch
          query={finder.query}
          searching={finder.searching}
          found={found.length}
          onChange={finder.setQuery}
        />
      ) : null}
      <div className={cn("-mx-1 min-h-24 flex-1 overflow-y-auto px-1", CARD_FOCUS_CLASS)}>
        {data === null ? (
          <p className="py-6 text-center text-ui-sm text-foreground-subtle" role="status">
            {issue ? text("changes.failed") : intl.formatMessage({ id: "common.loading" })}
            {issue ? (
              <Button
                type="button"
                variant="outline"
                className="ml-2"
                onClick={() => void refresh()}
              >
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            ) : null}
          </p>
        ) : found.length === 0 ? (
          <p className="py-6 text-center text-ui-sm text-foreground-subtle">
            {text(finder.searching ? "changes.noMatch" : "changes.none")}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {task.documents
              .filter(({ number }) => visible.some((change) => change.document === number))
              .map((document) => (
                <section key={document.number} className="flex min-w-0 flex-col gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <h3 className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
                      {title(document.title)}
                    </h3>
                    {document.url ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="text-foreground-subtle"
                        onClick={() => onOpenDocument(document.url!)}
                      >
                        {text("changes.openDocument")}
                      </Button>
                    ) : null}
                  </div>
                  <ul className="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border">
                    {visible
                      .filter((change) => change.document === document.number)
                      .map((change) => (
                        <li key={change.id} className="px-3 py-2">
                          <ChangeRow
                            change={change}
                            withGrid={severalGrids}
                            leading={
                              choosable ? (
                                <Checkbox
                                  className={change.undoable ? "mt-0.5" : "invisible mt-0.5"}
                                  aria-label={spot(change.spot, severalGrids)}
                                  disabled={!change.undoable}
                                  checked={change.undoable && ticked.has(change.id)}
                                  onCheckedChange={(checked) =>
                                    setTicked((previous) => {
                                      const next = new Set(previous);
                                      if (checked === true) next.add(change.id);
                                      else next.delete(change.id);
                                      return next;
                                    })
                                  }
                                />
                              ) : null
                            }
                          />
                        </li>
                      ))}
                  </ul>
                </section>
              ))}
            {finder.left > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="text-foreground-subtle"
                onClick={finder.showMore}
              >
                {text("changes.more", { count: count(finder.left) })}
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {expiresAt !== null ? (
        <DialogFooter
          className={cn("flex-row flex-wrap items-center justify-between", CARD_FOCUS_CLASS)}
        >
          <span className="min-w-0 flex-1 text-ui-sm text-foreground-subtle">
            {text("changes.kept", { date: day(expiresAt) })}
          </span>
          <Button
            type="button"
            variant="ghost"
            className="text-foreground-subtle"
            disabled={actions.pending}
            onClick={() => void clear()}
          >
            {text("changes.clearNow")}
          </Button>
          {choosable ? (
            <Button
              type="button"
              disabled={actions.pending || chosen.length === 0}
              data-testid={TID_ASSISTANT_UNDO_CHOSEN}
              onClick={() => onUndo(chosen)}
            >
              {chosen.length === 0
                ? text("changes.undoNone")
                : counted("changes.undoChosen", chosen.length)}
            </Button>
          ) : null}
        </DialogFooter>
      ) : null}
    </>
  );
}
