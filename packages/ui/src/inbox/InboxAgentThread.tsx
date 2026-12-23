import { useMemo, useState } from "react";
import { ArrowLeftIcon, SendIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { INBOX_BROADCAST_CHANNEL, type IInboxAgentsService } from "@mcode/services";
import {
  INBOX_LIMITS,
  type AgentAnswerState,
  type AgentContact,
  type AgentQuestion,
} from "@mcode/shared";
import {
  TID_INBOX_AGENT_ASK,
  TID_INBOX_AGENT_BACK,
  TID_INBOX_AGENT_INPUT,
  TID_INBOX_AGENT_REMOVE,
  TID_INBOX_AGENT_THREAD,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelIconButton, useServiceQuery } from "@/panel-kit/index.js";
import { AgentQuestionCard } from "./InboxAgentQuestion.js";
import { reportInboxFailure } from "./inboxErrors.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxMemory } from "./inboxMemory.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxSendDialog } from "./InboxSendDialog.js";
import { useInboxText } from "./inboxText.js";
import { useConfirmedSend, type SendOutcome } from "./useConfirmedSend.js";
import { useInboxServices } from "./useInboxServices.js";
import { loadPages } from "./useInboxItems.js";

const PAGE = 20;

function sendOutcome(question: AgentQuestion): SendOutcome {
  const status: Partial<Record<AgentAnswerState, SendOutcome["status"]>> = {
    sending: "sending",
    "send-unknown": "unknown",
    "send-failed": "failed",
  };
  return { status: status[question.state] ?? "sent", issue: question.issue };
}

/** 和一个机器人的问答。每个问题都要在确认框里点过才发。 */
export function InboxAgentThread({
  agents,
  contact,
  onBack,
  onRemove,
}: {
  agents: IInboxAgentsService;
  contact: AgentContact;
  onBack: () => void;
  onRemove: () => void;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { broadcast } = useInboxServices();
  const { productName, accountOf } = useInboxPage();
  const [wanted, setWanted] = useState(PAGE);
  const contactId = contact.id;
  const load = useMemo(
    () => () => loadPages((page) => agents.listQuestions({ contactId, ...page }), wanted),
    [agents, contactId, wanted],
  );
  const list = useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active: true,
    keepPrevious: true,
    report: (error) => reportInboxFailure("agent-questions", error),
  });
  // 服务给的是新的在前，对话里从早到晚排。
  const questions = useMemo(() => [...(list.data?.items ?? [])].reverse(), [list.data]);
  const [drafts, setDrafts] = useInboxMemory("agentQuestions", {});
  const question = drafts[contactId] ?? "";
  const setQuestion = (value: string) =>
    setDrafts((previous) => ({ ...previous, [contactId]: value }));

  const send = useConfirmedSend<{ text: string }>({
    submit: async (requestId, content) =>
      sendOutcome(await agents.ask({ requestId, contactId, text: content.text })),
    lookup: async (requestId) => {
      const recent = await agents.listQuestions({ contactId, limit: PAGE });
      const found = recent.items.find((item) => item.id === requestId);
      return found ? sendOutcome(found) : null;
    },
    reload: (content) => Promise.resolve(content),
    onSettled: (_status, content) => {
      // 关掉确认框之后可能已经在写下一个问题了。
      setDrafts((previous) =>
        previous[contactId]?.trim() === content.text ? { ...previous, [contactId]: "" } : previous,
      );
      void list.refresh();
    },
  });

  const latest = questions.at(-1);
  const waiting =
    latest !== undefined &&
    (latest.checking || latest.state === "sending" || latest.state === "send-unknown");
  const canAsk = question.trim().length > 0 && !waiting && list.data !== null;
  const product = productName(contact.connectorId);
  const account = accountOf(contact.accountId);
  const identity = account
    ? [account.name, account.organization].filter(Boolean).join(" · ") || null
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid={TID_INBOX_AGENT_THREAD}>
      <header className="flex shrink-0 items-center gap-1.5 border-b border-border px-4 py-3 @xl/inbox:px-6">
        <PanelIconButton
          label={text("agents.back")}
          icon={ArrowLeftIcon}
          className="-ml-1.5 @3xl/inbox:hidden"
          data-testid={TID_INBOX_AGENT_BACK}
          onClick={onBack}
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-ui-lg font-semibold text-foreground">{contact.name}</h2>
          <p className="truncate text-ui-sm text-foreground-subtle">
            {[product, contact.code].filter(Boolean).join(" · ")}
          </p>
        </div>
        <PanelIconButton
          label={text("agents.remove")}
          icon={Trash2Icon}
          data-testid={TID_INBOX_AGENT_REMOVE}
          onClick={onRemove}
        />
      </header>
      {/* 倒着排的容器让浏览器自己停在最底下，回复变长时也跟着。 */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-4 py-4 @xl/inbox:px-6">
        {list.data === null ? (
          list.issue ? (
            <PanelEmpty icon={TriangleAlertIcon} title={text("list.loadFailed")}>
              <p className="text-ui-sm text-foreground-subtle">
                <InboxIssueText issue={list.issue} />
              </p>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="mt-1"
                onClick={() => void list.refresh()}
              >
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            </PanelEmpty>
          ) : (
            <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
              {intl.formatMessage({ id: "common.loading" })}
            </p>
          )
        ) : questions.length === 0 ? (
          <p className="m-auto max-w-md text-center text-ui-sm text-foreground-subtle">
            {text("agents.noQuestions", { product })}
          </p>
        ) : (
          <div className="mb-auto flex w-full flex-col gap-6">
            {list.data.items.length < list.data.total ? (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="self-center text-foreground-subtle"
                disabled={list.loading}
                onClick={() => setWanted((value) => value + PAGE)}
              >
                {text("agents.earlier")}
              </Button>
            ) : null}
            {questions.map((item) => (
              <AgentQuestionCard
                key={item.id}
                agents={agents}
                question={item}
                agentName={contact.name}
                product={product}
                onChanged={list.refresh}
                // 输入框里已经写了别的，接在后面，不能盖掉。
                onAskAgain={(again) =>
                  setQuestion(question.trim() ? `${question}\n${again}` : again)
                }
              />
            ))}
          </div>
        )}
      </div>
      <form
        className="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3 @xl/inbox:px-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAsk) send.open({ text: question.trim() });
        }}
      >
        <Textarea
          className="max-h-40 min-h-16 rounded-lg border-input-border bg-input px-3 hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-0 compact-web:text-mobile-input-safe"
          value={question}
          maxLength={INBOX_LIMITS.maxSendChars}
          placeholder={text("agents.placeholder", { name: contact.name })}
          aria-label={text("agents.question")}
          data-testid={TID_INBOX_AGENT_INPUT}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            // 输入法组字时的回车是在选字。
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (canAsk) send.open({ text: question.trim() });
          }}
        />
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-ui-sm text-foreground-subtle">
            {latest?.state === "send-unknown"
              ? text("agents.resolveFirst")
              : text(waiting ? "agents.waitFirst" : "agents.kept", { product })}
          </p>
          <Button type="submit" size="lg" disabled={!canAsk} data-testid={TID_INBOX_AGENT_ASK}>
            <SendIcon data-icon="inline-start" aria-hidden="true" />
            {text("agents.ask")}
          </Button>
        </div>
      </form>
      <InboxSendDialog
        send={send}
        title={text("agents.confirmTitle")}
        facts={(content) => ({
          recipient: contact.name,
          recipientDetail: [product, contact.code].filter(Boolean).join(" · "),
          identity,
          text: content.text,
          notice: text("agents.kept", { product }),
        })}
      />
    </div>
  );
}
