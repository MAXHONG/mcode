import { useCallback, useMemo, useRef, useState } from "react";
import { HistoryIcon, MessageCircleQuestionIcon, MessageCircleXIcon } from "lucide-react";
import { LIBRARY_ANSWERS_BROADCAST_CHANNEL } from "@mcode/services";
import type {
  LibraryCitation,
  LibraryConversationSummary,
  LibraryOverview,
  LibraryTurn,
} from "@mcode/shared";
import { TID_LIBRARY_ANSWERS, TID_LIBRARY_HISTORY } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelNotice } from "@/panel-kit/index.js";
import { LibraryConversationList } from "./LibraryConversationList.js";
import type { LibraryCoverageGroup } from "./LibraryCoverageNote.js";
import { libraryIssueText, useLibraryErrorToast } from "./libraryErrors.js";
import type { LibraryOriginalTarget } from "./LibraryOriginalPanel.js";
import { useRememberedState } from "./libraryPageMemory.js";
import { LibraryQuestionInput } from "./LibraryQuestionInput.js";
import { LibraryThread } from "./LibraryThread.js";
import type { LibraryDocumentFilters } from "./useLibraryDocuments.js";
import { useLibraryQuery, type LibraryQuery } from "./useLibraryQuery.js";
import { useLibraryServices } from "./useLibraryServices.js";

const NEW_CONVERSATION = "";
const EXAMPLE_IDS = ["library.question.example1", "library.question.example2"] as const;

/** 对话列表 + 问答。conversationId 为 null 表示正在写一个新问题。 */
export function LibraryAnswersTab({
  active,
  overview,
  conversations,
  conversationId,
  onConversationChange,
  onAsked,
  onOpenOriginal,
  onShowDocuments,
  onOpenModels,
  onSaveRule,
}: {
  active: boolean;
  overview: LibraryOverview;
  conversations: LibraryQuery<LibraryConversationSummary[]>;
  conversationId: string | null;
  onConversationChange: (id: string | null) => void;
  /** 问题已经保存到 to；仍停在 from 时才切过去，离开了资料库页也要记下。 */
  onAsked: (from: string | null, to: string) => void;
  onOpenOriginal: (target: LibraryOriginalTarget) => void;
  onShowDocuments: (filters: Partial<LibraryDocumentFilters>) => void;
  onOpenModels: () => void;
  onSaveRule: (turn: LibraryTurn) => void;
}) {
  const { intl } = useMcodeIntl();
  const { answers } = useLibraryServices();
  const showError = useLibraryErrorToast();
  const requestConfirmation = useConfirmDialog();
  const [drafts, setDrafts] = useRememberedState<Readonly<Record<string, string>>>(
    "question-drafts",
    {},
  );
  const [sending, setSending] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  // 只影响窄屏：列表和问答轮流占满一栏。
  const [historyOpen, setHistoryOpen] = useState(false);
  const currentConversation = useRef(conversationId);
  currentConversation.current = conversationId;

  const load = useMemo(
    () => (answers && conversationId ? () => answers.getConversation(conversationId) : null),
    [answers, conversationId],
  );
  const conversation = useLibraryQuery(load, {
    channel: LIBRARY_ANSWERS_BROADCAST_CHANNEL,
    active,
  });
  const turns = conversation.data?.turns ?? [];
  const answering = turns.some((turn) => turn.status === "running");
  const draftKey = conversationId ?? NEW_CONVERSATION;
  const draft = drafts[draftKey] ?? "";
  const setDraft = (key: string, value: string) =>
    setDrafts((previous) => ({ ...previous, [key]: value }));

  const hasDocuments = overview.counts.total > 0;
  const hasModel = overview.settings.readerModel !== null;
  const canAsk = hasDocuments && hasModel && !answering && !sending;

  /** 没整理好的文档可能在排队，也可能是整理失败，跳到此刻能看到它们的筛选。 */
  const showCoverage = (group: LibraryCoverageGroup) => {
    if (typeof group === "object")
      return onShowDocuments({ source: { connector: group.connector, scope: null } });
    const { queued, reading } = overview.counts;
    switch (group) {
      case "listed":
        return onShowDocuments({ status: "listed" });
      case "noAccess":
        return onShowDocuments({ status: "no-access" });
      case "notReady":
        // 正在整理的文档不属于任何一个筛选。
        if (queued + reading > 0) return onShowDocuments(queued > 0 ? { status: "queued" } : {});
    }
    onShowDocuments({ status: "attention" });
  };

  const open = (id: string | null) => {
    onConversationChange(id);
    setHistoryOpen(false);
    if (id === null) setFocusKey((key) => key + 1);
  };

  /** 保存问题即返回，回答进度随广播更新；失败时草稿原样保留。 */
  const ask = async (question: string): Promise<boolean> => {
    if (!answers || !canAsk) return false;
    setSending(true);
    try {
      const result = await answers.ask({ conversationId, question });
      if (result.conversationId === conversationId) void conversation.refresh();
      else onAsked(conversationId, result.conversationId);
      void conversations.refresh();
      return true;
    } catch (error) {
      showError("ask", error);
      void conversation.refresh();
      return false;
    } finally {
      setSending(false);
    }
  };
  const sendDraft = async () => {
    const question = draft.trim();
    if (question && (await ask(question)))
      setDrafts((previous) =>
        previous[draftKey]?.trim() === question ? { ...previous, [draftKey]: "" } : previous,
      );
  };

  const stop = async (turnId: string) => {
    if (!answers) return;
    try {
      await answers.cancelTurn(turnId);
      await conversation.refresh();
    } catch (error) {
      showError("cancel", error);
    }
  };

  const remove = async (target: LibraryConversationSummary) => {
    const confirmed = await requestConfirmation({
      title: intl.formatMessage({ id: "library.conversation.removeTitle" }),
      description: target.title,
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (!confirmed || !answers) return;
    try {
      await answers.removeConversation(target.id);
      if (currentConversation.current === target.id) onConversationChange(null);
      await conversations.refresh();
    } catch (error) {
      showError("remove-conversation", error);
    }
  };

  const openCitation = useCallback(
    (citation: LibraryCitation) =>
      onOpenOriginal({ documentId: citation.documentId, anchor: citation.anchor }),
    [onOpenOriginal],
  );

  const body = () => {
    if (conversationId === null)
      return (
        <PanelEmpty
          icon={MessageCircleQuestionIcon}
          title={intl.formatMessage({ id: "library.question.title" })}
          description={intl.formatMessage({ id: "library.question.description" })}
        >
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {EXAMPLE_IDS.map((id) => (
              <Button
                key={id}
                type="button"
                variant="outline"
                size="lg"
                className="h-auto max-w-full py-1.5 whitespace-normal"
                onClick={() => {
                  setDraft(draftKey, intl.formatMessage({ id }));
                  setFocusKey((key) => key + 1);
                }}
              >
                {intl.formatMessage({ id })}
              </Button>
            ))}
          </div>
        </PanelEmpty>
      );
    if (conversation.data)
      return (
        <LibraryThread
          key={conversationId}
          turns={turns}
          canAsk={canAsk}
          actions={{
            onOpenCitation: openCitation,
            onShowDocuments: showCoverage,
            onSaveRule,
            onOpenModels,
            onStop: (turnId) => void stop(turnId),
            onAskAgain: (question) => void ask(question),
          }}
        />
      );
    if (conversation.loading)
      return (
        <p className="flex-1 p-6 text-ui-sm text-foreground-subtle" role="status">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      );
    return (
      <PanelEmpty
        icon={MessageCircleXIcon}
        title={
          conversation.issue
            ? libraryIssueText(intl, conversation.issue)
            : intl.formatMessage({ id: "library.conversation.removed" })
        }
      >
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="mt-1"
          onClick={() => (conversation.issue ? void conversation.refresh() : open(null))}
        >
          {intl.formatMessage({
            id: conversation.issue ? "common.retry" : "library.conversation.new",
          })}
        </Button>
      </PanelEmpty>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-testid={TID_LIBRARY_ANSWERS}>
      <LibraryConversationList
        className={cn(!historyOpen && "@max-3xl/library:hidden")}
        conversations={conversations}
        selectedId={conversationId}
        onSelect={open}
        onCreate={() => open(null)}
        onRemove={(target) => void remove(target)}
      />
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          historyOpen && "@max-3xl/library:hidden",
        )}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 @3xl/library:hidden">
          <Button
            type="button"
            variant="ghost"
            data-testid={TID_LIBRARY_HISTORY}
            onClick={() => setHistoryOpen(true)}
          >
            <HistoryIcon data-icon="inline-start" aria-hidden="true" />
            {intl.formatMessage({ id: "library.conversation.list" })}
          </Button>
          <span className="min-w-0 flex-1 truncate text-right text-ui-sm text-foreground-subtle">
            {conversation.data?.title}
          </span>
        </div>
        {body()}
        <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-4 pb-4 @xl/library:px-6">
          {!hasDocuments ? (
            <PanelNotice
              tone="neutral"
              action={
                <Button type="button" variant="outline" onClick={() => onShowDocuments({})}>
                  {intl.formatMessage({ id: "library.question.goImport" })}
                </Button>
              }
            >
              {intl.formatMessage({ id: "library.question.noDocuments" })}
            </PanelNotice>
          ) : !hasModel ? (
            <PanelNotice
              tone="warning"
              action={
                <Button type="button" variant="outline" onClick={onOpenModels}>
                  {intl.formatMessage({ id: "library.model.choose" })}
                </Button>
              }
            >
              {intl.formatMessage({ id: "library.question.noModel" })}
            </PanelNotice>
          ) : null}
          <LibraryQuestionInput
            value={draft}
            disabled={!canAsk}
            sending={sending}
            focusKey={focusKey}
            onChange={(value) => setDraft(draftKey, value)}
            onSend={() => void sendDraft()}
          />
        </div>
      </div>
    </div>
  );
}
