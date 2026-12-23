import { useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import type { IInboxAgentsService } from "@mcode/services";
import type { AgentQuestion, AgentReply } from "@mcode/shared";
import { TID_INBOX_AGENT_QUESTION, TID_INBOX_AGENT_REPLY, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText, InboxSendFailureText } from "./InboxIssueText.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxPlainText } from "./InboxPlainText.js";
import { InboxSendStatus } from "./InboxSendStatus.js";
import { useInboxText } from "./inboxText.js";

/** 一个问题和它的回复。回复是不可信内容，只显示文字；要不要用到别处由用户点。 */
export function AgentQuestionCard({
  agents,
  question,
  agentName,
  product,
  onChanged,
  onAskAgain,
}: {
  agents: IInboxAgentsService;
  question: AgentQuestion;
  agentName: string;
  product: string;
  onChanged: () => Promise<void>;
  /** 没有发出去的问题，放回输入框。 */
  onAskAgain: (text: string) => void;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const showError = useInboxErrorToast();
  const { state } = question;
  const resolve = async (delivered: boolean) => {
    try {
      await agents.resolveSend({ questionId: question.id, delivered });
      await onChanged();
    } catch (error) {
      showError("agent-resolve", error);
    }
  };

  if (state === "sending" || state === "send-unknown") {
    return (
      <InboxSendStatus
        status={state === "sending" ? "sending" : "unknown"}
        sentText={question.text}
        startedAt={question.askedAt}
        product={product}
        onOpenPlatform={null}
        onResolve={resolve}
      />
    );
  }
  return (
    <article
      className="flex flex-col gap-3"
      data-testid={testId(TID_INBOX_AGENT_QUESTION, question.id)}
      data-state={state}
    >
      <div className="flex max-w-[min(40rem,88%)] flex-col items-end gap-1 self-end">
        <time
          className="px-1 text-ui-sm tabular-nums text-foreground-subtle"
          dateTime={new Date(question.askedAt).toISOString()}
        >
          {formats.moment(question.askedAt)}
        </time>
        <div className="rounded-xl bg-selected px-3 py-2 text-ui-base leading-6 text-foreground select-text">
          <InboxPlainText text={question.text} />
        </div>
      </div>
      {question.previousUnanswered ? (
        <p className="text-ui-sm text-foreground-subtle">{text("agents.previousUnanswered")}</p>
      ) : null}
      {question.replies.map((reply) => (
        <ReplyBubble key={reply.id} reply={reply} agentName={agentName} product={product} />
      ))}
      {state === "send-failed" ? (
        <PanelNotice
          tone="danger"
          role="status"
          action={
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="text-foreground"
              onClick={() => onAskAgain(question.text)}
            >
              {text("agents.askAgain")}
            </Button>
          }
        >
          <InboxSendFailureText issue={question.issue} />
        </PanelNotice>
      ) : (
        <AnswerState agents={agents} question={question} product={product} onChanged={onChanged} />
      )}
    </article>
  );
}

function AnswerState({
  agents,
  question,
  product,
  onChanged,
}: {
  agents: IInboxAgentsService;
  question: AgentQuestion;
  product: string;
  onChanged: () => Promise<void>;
}) {
  const text = useInboxText();
  const showError = useInboxErrorToast();
  const [busy, setBusy] = useState(false);
  const { state, checking } = question;
  if (state === "answered" && !checking) return null;

  const check = async (active: boolean) => {
    setBusy(true);
    try {
      await agents.check({ questionId: question.id, active });
      await onChanged();
    } catch (error) {
      showError("agent-check", error);
    } finally {
      setBusy(false);
    }
  };
  // 已经不再查了，不能还写着“正在等”。
  const label = !checking && (state === "waiting" || state === "answering") ? "stopped" : state;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-foreground-subtle"
      role="status"
    >
      {checking ? (
        <LoaderCircleIcon
          className="size-3.5 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : null}
      <span className={state === "needs-confirm" || state === "failed" ? "text-foreground" : ""}>
        {text(`agents.state.${label}`, { product })}
        {question.issue ? (
          <>
            {" "}
            <InboxIssueText issue={question.issue} />
          </>
        ) : null}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-ui-sm text-foreground underline underline-offset-2"
        disabled={busy}
        onClick={() => void check(!checking)}
      >
        {text(checking ? "agents.stopChecking" : "agents.checkAgain")}
      </Button>
    </div>
  );
}

function ReplyBubble({
  reply,
  agentName,
  product,
}: {
  reply: AgentReply;
  agentName: string;
  product: string;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { onUseInNewTask } = useInboxPage();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reply.text);
      toast(text("draft.copied"), { variant: "success" });
    } catch {
      toast(text("draft.copyFailed"), { variant: "warning" });
    }
  };
  return (
    <div
      className="flex max-w-[min(44rem,92%)] flex-col items-start gap-1 self-start"
      data-testid={TID_INBOX_AGENT_REPLY}
    >
      <p className="flex max-w-full items-baseline gap-2 px-1 text-ui-sm text-foreground-subtle">
        <span className="min-w-0 truncate font-medium text-foreground">{agentName}</span>
        <time className="tabular-nums" dateTime={new Date(reply.sentAt).toISOString()}>
          {formats.clock(reply.sentAt)}
        </time>
      </p>
      <div className="max-w-full rounded-xl bg-surface px-3 py-2 text-ui-base leading-6 text-foreground select-text">
        {reply.readable ? (
          <InboxPlainText text={reply.text} />
        ) : (
          <span className="text-foreground-subtle">{text("agents.unreadable", { product })}</span>
        )}
      </div>
      {reply.readable && reply.text ? (
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-ui-sm text-foreground-subtle"
            onClick={() => void copy()}
          >
            {text("draft.copy")}
          </Button>
          {onUseInNewTask ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-ui-sm text-foreground-subtle"
              onClick={() => onUseInNewTask(reply.text)}
            >
              {text("agents.useInTask")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
