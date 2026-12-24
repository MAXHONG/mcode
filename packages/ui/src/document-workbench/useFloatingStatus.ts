import { useEffect, useLayoutEffect, useMemo, type RefObject } from "react";
import type { AssistantMessage, AssistantTask, AssistantThread } from "@mcode/shared";
import {
  useConversationPanePresentation,
  type FloatingAnswerDetails,
} from "@/side-pane-full-view/index.js";
import { resultHeadline, todoCount } from "./ResultCard.js";
import { isUntouched } from "./ThreadMessages.js";
import type { TaskActions } from "./useTaskActions.js";
import { useWorkbenchText, type WorkbenchText } from "./workbenchText.js";

/** 浮窗收起时只露出底部一块，要知道它有多高。 */
export function useDockHeight(dock: RefObject<HTMLElement | null>): void {
  const { reportComposerDockHeight } = useConversationPanePresentation();
  useLayoutEffect(() => {
    const element = dock.current;
    if (!element) return;
    const report = () => reportComposerDockHeight(element.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [dock, reportComposerDockHeight]);
}

/** 气泡里最多逐项写这么多件事。 */
const MAX_LISTED = 3;

type Undo = TaskActions["undo"];
type Answer = { text: string; details?: FloatingAnswerDetails };

/**
 * 告诉浮窗正在做、在等用户，还是有了结果。做完、停住、列出表格时浮窗直接展开；用户正在操作网页就只弹气泡，
 * 所以要紧的内容和按钮也一起给。
 */
export function useFloatingStatus(
  threadId: string | null,
  thread: AssistantThread | null,
  { undo }: TaskActions,
): void {
  const { reportFloatingStatus } = useConversationPanePresentation();
  const workbench = useWorkbenchText();
  const tasks = thread?.tasks ?? [];
  const running = tasks.some(({ state }) => state === "reading" || state === "running");
  const waiting = tasks.find((task) => task.state === "waiting");
  const stopped = tasks.find((task) => task.state === "stopped" && task.stop?.reason !== "user");
  const blocking = waiting?.card?.id ?? (stopped ? `${stopped.id}:stopped` : null);
  const current = useMemo(() => (thread ? currentTask(thread.tasks) : null), [thread]);
  const answer = useMemo(
    () => (thread && current ? answerOf(thread, current, workbench, undo) : null),
    [current, thread, undo, workbench],
  );
  // 退回更早的一次之后，它又成了最新的，所以连着结束时间。
  const turnKey = current ? `${current.id}:${current.state}:${current.finishedAt ?? ""}` : null;
  const turnRunning =
    current !== null &&
    (current.state === "reading" ||
      current.state === "running" ||
      (current.state === "waiting" && answer === null));
  const rowId = tasks.length;
  useEffect(() => {
    reportFloatingStatus({
      running,
      blockingInteractionId: blocking,
      ownerKey: threadId ?? "new",
      latestTurn: {
        turnKey,
        running: turnRunning,
        answer: answer ? { rowId, ...answer } : null,
      },
    });
  }, [answer, blocking, reportFloatingStatus, rowId, running, threadId, turnKey, turnRunning]);
}

/** 没做完的；都做完了就是最后结束的那一次，不一定是最后说的那一句。 */
function currentTask(tasks: readonly AssistantTask[]): AssistantTask | null {
  return (
    tasks.findLast(({ state }) => state !== "done") ??
    tasks.reduce<AssistantTask | null>(
      (latest, task) =>
        latest === null || (task.finishedAt ?? 0) >= (latest.finishedAt ?? 0) ? task : latest,
      null,
    )
  );
}

function answerOf(
  { messages }: AssistantThread,
  task: AssistantTask,
  workbench: WorkbenchText,
  undo: Undo,
): Answer | null {
  const { text } = workbench;
  // 停住或等着的时候问了一句：要看的是这句回答，不是又说一遍“已经停下”。
  const reply = task.state === "done" ? null : replyOf(messages, task);
  if (reply) return messageAnswer(reply, workbench);
  if (task.state === "stopped") {
    const lines = task.result && !task.undoing ? [resultHeadline(task, workbench)] : [];
    return {
      text: text(task.undoing ? "stopped.undoing" : `stopped.${task.stop?.reason ?? "title"}`),
      details: { lines, openLabel: text("result.open"), action: null },
    };
  }
  if (task.state !== "done") return null;
  if (task.result)
    return { text: resultHeadline(task, workbench), details: resultDetails(task, workbench, undo) };
  if (isUntouched(task, messages)) return { text: text("thread.declined") };
  const message = messages.findLast(
    ({ role, taskId }) => role === "assistant" && taskId === task.id,
  );
  return message ? messageAnswer(message, workbench) : null;
}

/** AI 刚回答完、任务回到停住或等着的样子；之后又动过的不算。 */
function replyOf(
  messages: readonly AssistantMessage[],
  { id, state, finishedAt }: AssistantTask,
): AssistantMessage | null {
  if ((state !== "stopped" && state !== "waiting") || finishedAt === null) return null;
  const last = messages.findLast(({ taskId }) => taskId === id);
  return last?.role === "assistant" && last.createdAt >= finishedAt ? last : null;
}

function messageAnswer(message: AssistantMessage, { text }: WorkbenchText): Answer | null {
  // 表格、步骤、退回和授权的按钮都在会话里，气泡装不下。
  const isUngranted = message.reading?.some(({ coverage }) => coverage.grant) ?? false;
  const isPlain = message.rowsId === null && message.guides.length === 0 && message.undo === null;
  if (isPlain && !isUngranted) return message.text ? { text: message.text } : null;
  return {
    text: message.text || text("result.title"),
    details: {
      lines: [],
      openLabel: text(message.rowsId === null ? "result.open" : "rows.open"),
      action: null,
    },
  };
}

function resultDetails(
  task: AssistantTask,
  { text, counted, did }: WorkbenchText,
  undo: Undo,
): FloatingAnswerDetails {
  const { result, plan } = task;
  const finished = (plan?.items ?? []).filter(({ applied }) => applied > 0);
  const todos = result ? todoCount(result) : 0;
  // 只写“填好 24 处、填好 24 处”看不出是哪两件事，要连同那件事一起写；太多时标题里的总数就够了。
  const isListed = !result?.note && finished.length > 1 && finished.length <= MAX_LISTED;
  const lines = [
    result?.note ?? "",
    ...(isListed
      ? finished.map((item) =>
          [item.text.replace(/[。.]$/u, ""), did(item, item.applied)].filter(Boolean).join(" · "),
        )
      : []),
    todos > 0 ? counted("result.todos", todos) : "",
  ].filter((line) => line !== "");
  return {
    lines,
    openLabel: text("result.open"),
    action:
      (result?.undo.values ?? 0) > 0 && !task.undoing
        ? { label: text("result.undo"), run: () => undo(task, "values") }
        : null,
  };
}
