import { useRef } from "react";
import type {
  AssistantMessage,
  AssistantSendInput,
  AssistantTask,
  AssistantThread,
} from "@mcode/shared";
import { TID_ASSISTANT_MESSAGE } from "@mcode/shared/test-ids";
import { AnswerMarkdown } from "@/library/index.js";
import { GuideSteps } from "./GuideSteps.js";
import { ReadingNote } from "./ReadingNote.js";
import { ResultCard } from "./ResultCard.js";
import { RowsTable } from "./RowsTable.js";
import { SuggestedUndo } from "./SuggestedUndo.js";
import { UnreadGrants } from "./UnreadGrants.js";
import { useLatestInView } from "./useLatestInView.js";
import type { Ungranted } from "./useUngranted.js";
import type { TaskActions } from "./useTaskActions.js";
import { useWorkbenchText } from "./workbenchText.js";

type Entry =
  | { key: string; at: number; message: AssistantMessage; task: AssistantTask | undefined }
  | { key: string; at: number; result: AssistantTask }
  /** 一处都没做就结束了，例如点了“先不做”。要留一句话，不然看不出有没有改过。 */
  | { key: string; at: number; untouched: AssistantTask };

function taskOf(entry: Entry): string {
  if ("result" in entry) return entry.result.id;
  return "untouched" in entry ? entry.untouched.id : entry.message.taskId;
}

/** 点了“先不做”，或一处没改就不做了。只读的任务 AI 会回话，不用再说。 */
export function isUntouched(task: AssistantTask, messages: readonly AssistantMessage[]): boolean {
  return (
    task.state === "done" &&
    task.result === null &&
    (task.declined ||
      !messages.some(({ role, taskId }) => role === "assistant" && taskId === task.id))
  );
}

/** 说过的话，和每次任务的结果。没做完的任务显示在底部，不在这里。 */
function entriesOf({ messages, tasks }: AssistantThread): Entry[] {
  const said: Entry[] = messages.map((message) => ({
    key: message.id,
    at: message.createdAt,
    message,
    task: tasks.find((task) => task.id === message.taskId),
  }));
  const ended = tasks.flatMap((task): Entry[] => {
    if (task.state !== "done") return [];
    const at = task.finishedAt ?? task.startedAt;
    if (task.result) return [{ key: task.id, at, result: task }];
    return isUntouched(task, messages) ? [{ key: task.id, at, untouched: task }] : [];
  });
  // 退回之后结束时间会往后变，结果仍留在这次任务自己的位置。
  const order = new Map(tasks.map((task, index) => [task.id, index]));
  return [...said, ...ended].sort(
    (left, right) =>
      (order.get(taskOf(left)) ?? -1) - (order.get(taskOf(right)) ?? -1) ||
      Number(!("message" in left)) - Number(!("message" in right)) ||
      left.at - right.at,
  );
}

export function ThreadMessages({
  thread,
  actions,
  canAsk,
  onAsk,
  onGrant,
  onOpenDocument,
  reloadPageOf,
}: {
  thread: AssistantThread;
  actions: TaskActions;
  canAsk: boolean;
  onAsk(text: string, documents: AssistantSendInput["documents"]): void;
  /** 有几篇还没有授权所以没读：补上授权，接着读。 */
  onGrant(ungranted: Ungranted): void;
  onOpenDocument(url: string): void;
  /** 网页里开着的正是这次改的那一篇时，刷新它；不是就为 null。 */
  reloadPageOf(task: AssistantTask): (() => void) | null;
}) {
  const { text } = useWorkbenchText();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const entries = entriesOf(thread);
  // 一处都没改就不做了的任务没有结果卡片，不算。
  const lastResult = thread.tasks.findLast((task) => task.state === "done" && task.result)?.id;
  const locked = thread.tasks.some(({ state }) => state !== "done" && state !== "stopped");
  // 用户刚说了要撤销：等着的卡片不挡，正在做的才挡。
  const working = thread.tasks.some(({ state }) => state === "reading" || state === "running");
  // 后来又说了话、还有事没做完的，按钮就不在这里了：没做完的那一次自己会问。
  const settled = thread.tasks.every(({ state }) => state === "done");
  const lastAnswer = settled ? thread.messages.at(-1)?.id : undefined;
  const latest = entries.reduce<Entry | null>(
    (newest, entry) => (newest === null || entry.at >= newest.at ? entry : newest),
    null,
  );
  const userScroll = useLatestInView(scroller, content, latest);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" {...userScroll}>
      <div
        ref={content}
        role="log"
        aria-label={text("thread.log")}
        className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4"
      >
        {entries.map((entry) => (
          <div key={entry.key} data-entry={entry.key} className="min-w-0">
            {"result" in entry ? (
              <ResultCard
                task={entry.result}
                result={entry.result.result!}
                actions={actions}
                locked={locked}
                onOpenDocument={onOpenDocument}
                latest={entry.result.id === lastResult}
                onReloadPage={reloadPageOf(entry.result)}
              />
            ) : "untouched" in entry ? (
              <p
                className="text-ui-base text-foreground-subtle"
                data-testid={TID_ASSISTANT_MESSAGE}
              >
                {text("thread.declined")}
              </p>
            ) : (
              <MessageView
                message={entry.message}
                task={entry.task}
                tasks={thread.tasks}
                actions={actions}
                working={working}
                canAsk={canAsk}
                onAsk={onAsk}
                onGrant={entry.message.id === lastAnswer ? onGrant : null}
                onOpenDocument={onOpenDocument}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function MessageView({
  message,
  task,
  tasks,
  actions,
  working,
  canAsk,
  onAsk,
  onGrant,
  onOpenDocument,
}: {
  message: AssistantMessage;
  task: AssistantTask | undefined;
  tasks: readonly AssistantTask[];
  actions: TaskActions;
  /** 这段对话里有任务正在做。 */
  working: boolean;
  canAsk: boolean;
  onAsk(text: string, documents: AssistantSendInput["documents"]): void;
  /** 只有最新的一条回答能补授权接着读，别的为 null。 */
  onGrant: ((ungranted: Ungranted) => void) | null;
  onOpenDocument(url: string): void;
}) {
  const { text } = useWorkbenchText();
  const own = message.role === "user";
  const read = (message.reading ?? []).flatMap(({ document, coverage }) => {
    const found = task?.documents.find(({ number }) => number === document);
    return found ? [{ ...found, coverage }] : [];
  });
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid={TID_ASSISTANT_MESSAGE}
      data-role={message.role}
    >
      {message.text && own ? (
        <p className="ml-auto max-w-[85%] rounded-xl bg-secondary px-3 py-2 text-ui-base break-words whitespace-pre-wrap text-foreground">
          <span className="sr-only">{text("thread.you")}</span>
          {message.text}
        </p>
      ) : null}
      {message.text && !own ? (
        <div className="min-w-0 break-words text-foreground">
          <span className="sr-only">{text("thread.assistant")}</span>
          <AnswerMarkdown text={message.text} />
        </div>
      ) : null}
      {message.reading?.length === 0 ? (
        <p className="text-ui-sm text-foreground-subtle">{text("coverage.none")}</p>
      ) : null}
      {message.reading?.map(({ document, title, coverage }, index) => (
        // 没有打开的几篇没有编号；回答以后这份单子不再变，用次序就行。
        <ReadingNote key={document ?? `unopened-${index}`} title={title} coverage={coverage} />
      ))}
      {onGrant ? <UnreadGrants documents={read} disabled={!canAsk} onGrant={onGrant} /> : null}
      {message.rowsId ? (
        <RowsTable
          rowsId={message.rowsId}
          documents={task?.documents ?? []}
          canAsk={canAsk}
          onShowInDocument={(source) => onAsk(text("rows.showInDocument"), source ? [source] : [])}
        />
      ) : null}
      {message.undo ? (
        <SuggestedUndo
          suggestion={message.undo}
          suggestedAt={message.createdAt}
          tasks={tasks}
          actions={actions}
          locked={working}
          onOpenDocument={onOpenDocument}
        />
      ) : null}
      {message.guides.map((guide) => (
        <GuideSteps key={guide.id} guide={guide} />
      ))}
    </div>
  );
}
