import type { ReactNode } from "react";
import { TID_INBOX_BRIEF } from "@mcode/shared/test-ids";
import type { InboxTodo } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useInboxFormats } from "./inboxFormat.js";
import { useInboxText } from "./inboxText.js";

/** AI 写的一句话摘要和待办。待办带原话，点了跳到那条消息。 */
export function InboxBrief({
  summary,
  todos,
  onShowMessage,
}: {
  summary: string | null;
  todos: readonly InboxTodo[];
  onShowMessage: (messageId: string) => void;
}) {
  if (!summary && todos.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3"
      data-testid={TID_INBOX_BRIEF}
    >
      {summary ? (
        <p className="text-ui-base leading-6 [overflow-wrap:anywhere] text-foreground">{summary}</p>
      ) : null}
      <InboxTodos todos={todos} onShowMessage={onShowMessage} />
    </section>
  );
}

export function InboxTodos({
  todos,
  onShowMessage,
  children,
}: {
  todos: readonly InboxTodo[];
  onShowMessage: ((messageId: string) => void) | null;
  /** 每条待办下面的补充，例如展开的原消息。 */
  children?: (todo: InboxTodo) => ReactNode;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  if (todos.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-ui-sm text-foreground-subtle">{text("brief.todos")}</span>
      <ul className="flex flex-col gap-1">
        {todos.map((todo, index) => {
          const due = todo.due ? formats.due(todo.due) : null;
          const { messageId } = todo;
          return (
            <li key={index} className="flex flex-col gap-2">
              <div className="flex items-start gap-2 text-ui-base text-foreground">
                <span
                  className="mt-[0.55rem] size-1 shrink-0 rounded-full bg-foreground-subtle"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 leading-6 [overflow-wrap:anywhere]">
                  {todo.text}
                  {due ? (
                    <span
                      className={cn(
                        "ml-2 text-ui-sm whitespace-nowrap",
                        due.overdue ? "text-destructive" : "text-foreground-subtle",
                      )}
                    >
                      {text(due.overdue ? "brief.overdue" : "brief.due", { date: due.text })}
                    </span>
                  ) : null}
                </span>
                {messageId && onShowMessage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-ui-sm text-foreground-subtle"
                    onClick={() => onShowMessage(messageId)}
                  >
                    {text("brief.source")}
                  </Button>
                ) : null}
              </div>
              {children?.(todo)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
