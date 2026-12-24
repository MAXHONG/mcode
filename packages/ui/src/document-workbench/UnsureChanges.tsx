import { useState } from "react";
import type { AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_UNSURE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { ChangeRow } from "./ChangeRow.js";
import { useAssistantChanges } from "./useAssistantChanges.js";
import type { TaskActions } from "./useTaskActions.js";
import { hasSeveralGrids, useWorkbenchText } from "./workbenchText.js";

/** 不知道写没写成的几处：请用户到文档里看过后告诉结果。不会自动再写一遍。 */
export function UnsureChanges({
  task,
  actions,
  onOpenDocument,
}: {
  task: AssistantTask;
  actions: TaskActions;
  onOpenDocument(url: string): void;
}) {
  const { text, counted, documentTitle, spot } = useWorkbenchText();
  const { data } = useAssistantChanges({ taskId: task.id });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const unsure = (data ?? []).filter((change) => change.state === "unknown");
  if (unsure.length === 0) return null;
  const ids = unsure.map((change) => change.id);
  const several = ids.length > 1;
  // 只有一处时不用勾。几处时默认不勾：说错了，这一处可能被漏掉或写两遍。
  const chosen = several ? ids.filter((id) => ticked.has(id)) : ids;
  const severalGrids = hasSeveralGrids(unsure.map((change) => change.spot));
  const undoing = unsure.every((change) => change.undoing);
  const heading = counted(undoing ? "unsure.undoTitle" : "unsure.title", unsure.length);
  const documents = [...new Set(unsure.map((change) => change.document))];

  return (
    <section
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-2.5"
      aria-label={heading}
      data-testid={TID_ASSISTANT_UNSURE}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h4 className="text-ui-sm font-medium text-foreground">{heading}</h4>
        <p className="text-ui-sm text-foreground-subtle">
          {text(undoing ? "unsure.undoDescription" : "unsure.description")}
        </p>
      </div>
      <div className="flex max-h-60 min-w-0 flex-col gap-3 overflow-y-auto">
        {documents.map((number) => {
          const url = task.documents.find((item) => item.number === number)?.url ?? null;
          return (
            <div key={number} className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-center gap-2 text-ui-sm">
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {documentTitle(task.documents, number)}
                </span>
                {url ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenDocument(url)}
                  >
                    {text("unsure.look")}
                  </Button>
                ) : null}
              </div>
              {unsure
                .filter((change) => change.document === number)
                .map((change) => (
                  <ChangeRow
                    key={change.id}
                    change={change}
                    withGrid={severalGrids}
                    withState={false}
                    leading={
                      several ? (
                        <Checkbox
                          className="mt-0.5"
                          aria-label={spot(change.spot, severalGrids)}
                          checked={ticked.has(change.id)}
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
                ))}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        {([true, false] as const).map((applied) => (
          <Button
            key={String(applied)}
            type="button"
            variant="outline"
            disabled={actions.pending || chosen.length === 0}
            onClick={() => actions.resolveChanges(chosen, applied)}
          >
            {text(`unsure.${undoing ? "undo." : ""}${applied ? "applied" : "notApplied"}`)}
          </Button>
        ))}
        {several ? (
          <Button
            type="button"
            variant="ghost"
            className="ml-auto text-foreground-subtle"
            onClick={() => setTicked(new Set(chosen.length < ids.length ? ids : []))}
          >
            {text(chosen.length < ids.length ? "unsure.all" : "unsure.none")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
