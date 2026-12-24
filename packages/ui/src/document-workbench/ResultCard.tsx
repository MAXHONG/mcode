import { useState } from "react";
import type { AssistantResult, AssistantTask } from "@mcode/shared";
import {
  TID_ASSISTANT_CHANGES_OPEN,
  TID_ASSISTANT_RELOAD,
  TID_ASSISTANT_RESULT,
  TID_ASSISTANT_UNDO,
  TID_ASSISTANT_UNDO_VERSION,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { AgreedPlan } from "./AgreedPlan.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ChangesDialog, type ChangesFilter } from "./ChangesDialog.js";
import { GuideSteps } from "./GuideSteps.js";
import { ItemProgressList } from "./ItemProgressList.js";
import { UnsureChanges } from "./UnsureChanges.js";
import type { TaskActions } from "./useTaskActions.js";
import { useWorkbenchText, type WorkbenchText } from "./workbenchText.js";

/**
 * “改好 114 处，没做 5 处，1 处请你看一下”。全部由程序按核对结果写。只做了一件事时直接写那件事，例如
 * “删掉了 31 行”，不说成“改好”。
 */
export function resultHeadline(
  { plan, result }: AssistantTask,
  { text, counted, did, list }: WorkbenchText,
): string {
  if (!result) return text("result.nothing");
  const { counts } = result;
  const missed = counts.skipped + counts.notApplied;
  const applied = counts.applied - counts.notUndone;
  const touched = plan?.items.filter((item) => item.applied > 0) ?? [];
  const only = touched.length === 1 ? touched[0]! : null;
  const parts = [
    applied > 0 ? (only ? did(only, applied) : counted("result.applied", applied)) : null,
    counts.undone > 0 ? counted("result.undone", counts.undone) : null,
    counts.notUndone > 0 ? counted("result.left", counts.notUndone) : null,
    missed > 0 ? counted("result.missed", missed) : null,
    counts.unknown > 0 ? counted("result.unknown", counts.unknown) : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? list(parts) : text("result.nothing");
}

/** 要用户自己去做的有几件：接口做不到的，和没处理的评论。 */
export const todoCount = ({ todos, comments }: AssistantResult): number =>
  todos.length + comments.length;

/** 结果上的按钮，由外面排成一行；停住的任务也用它，那时已经改的可以先退回。 */
export function ResultActions({
  task,
  actions,
  locked,
  onOpenChanges,
  onReloadPage,
}: {
  task: AssistantTask;
  actions: TaskActions;
  /** 这段对话里有任务正在做或等用户决定，先不能退回更早的。 */
  locked: boolean;
  onOpenChanges(): void;
  onReloadPage: (() => void) | null;
}) {
  const { text } = useWorkbenchText();
  const { result } = task;
  if (!result) return null;
  const { undo } = result;
  return (
    <>
      {undo.values > 0 && !task.undoing ? (
        <Button
          type="button"
          variant="outline"
          disabled={actions.pending || locked}
          data-testid={TID_ASSISTANT_UNDO}
          onClick={() => actions.undo(task, "values")}
        >
          {text("result.undo")}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        data-testid={TID_ASSISTANT_CHANGES_OPEN}
        onClick={onOpenChanges}
      >
        {text("result.changes")}
      </Button>
      {onReloadPage ? (
        <Button
          type="button"
          variant="outline"
          data-testid={TID_ASSISTANT_RELOAD}
          onClick={onReloadPage}
        >
          {text("result.reload")}
        </Button>
      ) : null}
      {undo.version ? (
        <Button
          type="button"
          variant="outline"
          disabled={actions.pending || locked}
          data-testid={TID_ASSISTANT_UNDO_VERSION}
          onClick={() => actions.undo(task, "version")}
        >
          {text("result.undoVersion")}
        </Button>
      ) : null}
    </>
  );
}

/** 做完之后：每件事做了多少、哪几处没做、还要用户自己做什么、怎么退回。 */
export function ResultCard({
  task,
  result,
  actions,
  locked,
  latest,
  onOpenDocument,
  onReloadPage,
}: {
  task: AssistantTask;
  result: AssistantResult;
  actions: TaskActions;
  locked: boolean;
  /** 只有最近一次的结果提刷新网页。 */
  latest: boolean;
  onOpenDocument(url: string): void;
  onReloadPage: (() => void) | null;
}) {
  const workbench = useWorkbenchText();
  const { text, counted, list, title, changedDocuments } = workbench;
  const [changesView, setChangesView] = useState<ChangesFilter | null>(null);
  const { counts } = result;
  const notUndone = counts.notUndone > 0;
  const headline = resultHeadline(task, workbench);
  const items = task.plan?.items ?? [];
  // 只有一件事、全做完了，标题和 AI 的说明已经讲清，不再写第三遍。
  const told = items.length === 1 && result.note !== null && items[0]!.applied === items[0]!.total;
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-xl border border-card-border bg-card p-3",
        CARD_FOCUS_CLASS,
      )}
      aria-label={text("result.title")}
      data-testid={TID_ASSISTANT_RESULT}
      data-task-id={task.id}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="text-ui-base font-medium break-words text-foreground">{headline}</h3>
        <p className="text-ui-sm break-words text-foreground-subtle">
          {list(changedDocuments(task).map((document) => title(document.title)))}
        </p>
      </div>
      {items.length > 0 && !told ? (
        <ItemProgressList items={items} documents={task.documents} headline={headline} />
      ) : null}
      <NewViewNote task={task} />
      {task.declined ? (
        <p className="text-ui-sm text-foreground-subtle">{text("result.restDeclined")}</p>
      ) : null}
      {notUndone || counts.skipped + counts.notApplied > 0 ? (
        <button
          type="button"
          className="self-start rounded-sm text-ui-sm text-foreground underline underline-offset-2 outline-none"
          onClick={() => setChangesView("missed")}
        >
          {text(notUndone ? "result.whyLeft" : "result.whyMissed")}
        </button>
      ) : null}
      {counts.unknown > 0 ? (
        <UnsureChanges task={task} actions={actions} onOpenDocument={onOpenDocument} />
      ) : null}
      {result.note ? (
        <p className="text-ui-base break-words whitespace-pre-wrap text-foreground">
          {result.note}
        </p>
      ) : null}
      <ResultTodos task={task} result={result} />
      {result.newComments > 0 ? (
        <p className="text-ui-sm text-foreground-subtle">
          {counted("result.newComments", result.newComments)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <ResultActions
          task={task}
          actions={actions}
          locked={locked}
          onOpenChanges={() => setChangesView("all")}
          onReloadPage={latest ? onReloadPage : null}
        />
      </div>
      {latest && !onReloadPage && counts.applied + counts.undone > 0 ? (
        <p className="text-ui-sm text-foreground-subtle">{text("result.reloadHint")}</p>
      ) : null}
      <UndoNotes task={task} result={result} />
      <AgreedPlan task={task} />
      <ChangesDialog
        task={task}
        view={changesView}
        actions={actions}
        canUndo={!locked}
        onClose={() => setChangesView(null)}
        onOpenDocument={onOpenDocument}
      />
    </section>
  );
}

/** 筛选视图建好了，表格看着还是原来的样子，要说去哪里打开。两类表格放的地方不一样。 */
function NewViewNote({ task }: { task: AssistantTask }) {
  const { text } = useWorkbenchText();
  const kinds = new Set(
    (task.plan?.items ?? []).flatMap(({ action, applied, document }) =>
      action === "add-view" && applied > 0
        ? (task.documents.find(({ number }) => number === document)?.kind ?? [])
        : [],
    ),
  );
  return [...kinds].map((kind) => (
    <p key={kind} className="text-ui-sm break-words text-foreground-subtle">
      {text(kind === "sheet" ? "result.findSheetView" : "result.findTableView")}
    </p>
  ));
}

/** 要用户自己去做的：接口做不到的附步骤，没处理的评论写原因。 */
function ResultTodos({ task, result }: { task: AssistantTask; result: AssistantResult }) {
  const { text, counted, documentTitle } = useWorkbenchText();
  const count = todoCount(result);
  if (count === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-ui-sm font-medium text-foreground">{counted("result.todos", count)}</h4>
      <ul className="flex min-w-0 list-disc flex-col gap-2 pl-4 text-ui-sm text-foreground marker:text-foreground-subtle">
        {result.todos.map((todo, index) => (
          <li key={`todo-${index}`} className="min-w-0">
            <p className="break-words">
              {"cannotSort" in todo
                ? text("result.cannotSort", {
                    title: documentTitle(task.documents, todo.cannotSort),
                  })
                : todo.text}
            </p>
            {"guide" in todo && todo.guide ? (
              <div className="mt-1.5">
                <GuideSteps guide={todo.guide} />
              </div>
            ) : null}
          </li>
        ))}
        {result.comments.map((comment, index) => (
          <li key={`comment-${index}`} className="min-w-0 break-words">
            {text(comment.author ? "result.commentBy" : "result.comment", {
              name: comment.author ?? "",
              comment: comment.text,
              reason: comment.skipped
                ? text(`comments.skipped.${comment.skipped}`)
                : (comment.why ?? text("comments.skipped.no-action")),
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 能退到什么时候，哪些不在“退回去”里。要在点之前就看得到。 */
export function UndoNotes({ task, result }: { task: AssistantTask; result: AssistantResult }) {
  const { text, counted, day } = useWorkbenchText();
  const { values, locked, version, expiresAt } = result.undo;
  const sorted = task.plan?.items.some(({ action, applied }) => action === "sort" && applied > 0);
  const others = locked - (sorted ? 1 : 0);
  const notes = [
    values > 0 && expiresAt !== null ? text("result.undoUntil", { date: day(expiresAt) }) : null,
    sorted ? text(version ? "result.sortLocked" : "result.sortKept") : null,
    others > 0 ? counted(version ? "result.locked" : "result.lockedKept", others) : null,
  ].filter((note) => note !== null);
  if (notes.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-ui-sm break-words text-foreground-subtle">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}
