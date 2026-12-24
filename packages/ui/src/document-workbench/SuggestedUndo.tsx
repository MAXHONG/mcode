import type { AssistantMessage, AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_SUGGESTED_UNDO } from "@mcode/shared/test-ids";
import { useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ChangesDialog, type ChangesFilter } from "./ChangesDialog.js";
import type { TaskActions } from "./useTaskActions.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 用户打字说要撤销时，AI 只能建议，退回由用户在这里点；重新列一份“改回来”的计划会丢格式和位置。 */
export function SuggestedUndo({
  suggestion,
  suggestedAt,
  tasks,
  actions,
  locked,
  onOpenDocument,
}: {
  suggestion: NonNullable<AssistantMessage["undo"]>;
  suggestedAt: number;
  tasks: readonly AssistantTask[];
  actions: TaskActions;
  locked: boolean;
  onOpenDocument(url: string): void;
}) {
  const { text, counted, list, title, changedDocuments } = useWorkbenchText();
  const [changesView, setChangesView] = useState<ChangesFilter | null>(null);
  const target = tasks.find(({ id }) => id === suggestion.taskId);
  // 说完以后又动过的任务（例如已经退回），当时说的处数不能再用。
  const usable =
    target !== undefined &&
    !target.undoing &&
    (target.result?.undo.values ?? 0) > 0 &&
    (target.finishedAt ?? 0) <= suggestedAt;
  const titles = target ? changedDocuments(target) : [];
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-xl border border-card-border bg-card p-3",
        CARD_FOCUS_CLASS,
      )}
      data-testid={TID_ASSISTANT_SUGGESTED_UNDO}
    >
      <p
        className={cn(
          "text-ui-base break-words",
          usable ? "text-foreground" : "text-foreground-subtle",
        )}
      >
        {usable
          ? counted("suggestUndo.title", suggestion.places, {
              titles: list(titles.map((document) => title(document.title))),
            })
          : text("suggestUndo.gone")}
      </p>
      {target && usable ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={actions.pending || locked}
              onClick={() => actions.undo(target, "values", suggestion.changeIds ?? undefined)}
            >
              {text("result.undo")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setChangesView("applied")}>
              {text("result.changes")}
            </Button>
          </div>
          <ChangesDialog
            task={target}
            view={changesView}
            actions={actions}
            canUndo={!locked}
            onClose={() => setChangesView(null)}
            onOpenDocument={onOpenDocument}
          />
        </>
      ) : null}
    </div>
  );
}
