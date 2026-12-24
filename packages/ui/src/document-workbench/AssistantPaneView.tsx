import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquarePlusIcon, TriangleAlertIcon } from "lucide-react";
import {
  isApprovalText,
  type AssistantCard,
  type AssistantSendInput,
  type AssistantTask,
} from "@mcode/shared";
import {
  TID_ASSISTANT_DOCK,
  TID_ASSISTANT_NEW_THREAD,
  TID_ASSISTANT_PANE,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ConnectorSignIn, type ConnectorSignInRequest } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { LibraryModelDialog, useLibraryModelChoices, useLibraryOverview } from "@/library/index.js";
import { PanelEmpty, PanelIconButton, PanelNotice } from "@/panel-kit/index.js";
import { useConversationPanePresentation } from "@/side-pane-full-view/index.js";
import { AssistantIntro } from "./AssistantIntro.js";
import { usePageDocument } from "./assistantPages.js";
import { ComposerInput } from "./ComposerInput.js";
import type { DocumentAssistantPaneProps } from "./contract.js";
import { isPageInTask, PageStrip, targetsOf } from "./PageStrip.js";
import { approvalHint, planApproval, startLabelId } from "./planApproval.js";
import { TaskDock } from "./TaskDock.js";
import { ThreadMenu, useThreadList } from "./ThreadMenu.js";
import { ThreadMessages } from "./ThreadMessages.js";
import { unfinishedTasks, useAssistantThread, useRefreshOnSignIn } from "./useAssistantThread.js";
import { useComposer } from "./useComposer.js";
import { useDockHeight, useFloatingStatus } from "./useFloatingStatus.js";
import { useTaskActions } from "./useTaskActions.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, workbenchFailureText } from "./workbenchErrors.js";
import {
  cardKeyOf,
  useDraft,
  useMentions,
  useTicks,
  useWorkbenchMemory,
} from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

type Approval = { task: AssistantTask; card: AssistantCard; accepted: readonly string[] };

/** 重新打开时，这么久以内说过话的接着显示，再早的从新对话开始。 */
const RECENT_MS = 24 * 60 * 60 * 1000;

/** 会话。任务、计划和结果都归服务所有，这里只有正在写的话、勾选和当前是哪一段对话。 */
export function AssistantPaneView({
  pageUrl,
  onOpenDocument,
  onReloadPage,
  headerStart,
  headerEnd,
}: DocumentAssistantPaneProps) {
  const { intl } = useMcodeIntl();
  const { text, title: titleMark } = useWorkbenchText();
  const { documents } = useWorkbenchServices();
  const { presentation } = useConversationPanePresentation();
  const dock = useRef<HTMLDivElement>(null);

  const threads = useThreadList();
  const [remembered, setThread] = useWorkbenchMemory("thread", undefined);
  const threadId = remembered ?? null;
  const query = useAssistantThread(threadId);
  const thread = query.data;
  const [pageChoice, setPageChoice] = useWorkbenchMemory("pageChoice", null);
  const openThread = useCallback(
    (id: string | null) => {
      setThread(id);
      setPageChoice(null);
    },
    [setPageChoice, setThread],
  );
  // 刚打开、刷新或重启以后，回到没做完的那一段；都做完了就回到不久前说过话的，不然像是丢了。
  useEffect(() => {
    if (remembered !== undefined || !threads.data) return;
    const pending = threads.data.find(({ state }) => state !== null && state !== "done");
    const latest = threads.data.find(({ updatedAt }) => Date.now() - updatedAt < RECENT_MS);
    setThread((pending ?? latest)?.id ?? null);
  }, [remembered, setThread, threads.data]);
  // 在别的窗口里删掉了。
  const removed = threadId !== null && !query.loading && !query.issue && thread === null;
  useEffect(() => {
    if (removed) openThread(null);
  }, [openThread, removed]);

  const unfinished = unfinishedTasks(thread);
  const task = unfinished.at(-1) ?? null;
  const card = task?.state === "waiting" ? task.card : null;
  const actions = useTaskActions(query.refresh);
  const composer = useComposer(threadId, query.refresh);
  const [draft, setDraft] = useDraft(threadId);
  const [mentions, setMentions] = useMentions(threadId);
  const [ticked] = useTicks(card);
  // 只说眼前这张卡片：换了一张、点过“先不做”，这句话就不作数了。
  const [hint, setHint] = useState<{ card: string; text: string } | null>(null);
  const cardKey = card ? cardKeyOf(card) : null;
  const cardHint = hint !== null && hint.card === cardKey ? hint.text : null;
  const showHint = (words: string | null) =>
    setHint(words !== null && cardKey !== null ? { card: cardKey, text: words } : null);

  const page = usePageDocument(pageUrl);
  const targets = targetsOf(task);
  const inTask = isPageInTask(task, page);
  // 网页已经换到别的文档时，刷新它没有用。
  const reloadPageOf = (item: AssistantTask) => (isPageInTask(item, page) ? onReloadPage : null);
  const usesPage =
    pageChoice !== null && pageChoice.url === pageUrl ? pageChoice.use : targets.length === 0;
  const pageLibraryId = page.ready?.document.libraryId ?? null;
  useEffect(() => {
    if (!documents || !pageLibraryId) return;
    documents
      .noteOpened({ libraryId: pageLibraryId })
      .catch((error: unknown) => reportWorkbenchFailure("note-opened", error));
  }, [documents, pageLibraryId]);

  const { state: library, accept: acceptLibrary } = useLibraryOverview();
  const settings = library.overview?.settings ?? null;
  const [modelsOpen, setModelsOpen] = useState(false);
  const modelRef = settings?.answerModel ?? settings?.readerModel ?? null;
  const choices = useLibraryModelChoices(threadId === null && modelRef !== null);
  const needsModel =
    settings?.readerModel === null ||
    (composer.failure?.kind === "model" && composer.failure.code === "model-not-selected");

  const [signIn, setSignIn] = useState<ConnectorSignInRequest | null>(null);
  /** 点的是“授权并开始”：授权好了接着做刚才点的那一下。 */
  const afterGrant = useRef<Approval | null>(null);
  const openSignIn = (request: ConnectorSignInRequest, approval: Approval | null = null) => {
    afterGrant.current = approval;
    setSignIn(request);
  };
  const refreshThread = query.refresh;
  const refreshPage = page.refresh;
  const refreshAll = useCallback(() => {
    void refreshThread();
    void refreshPage();
  }, [refreshPage, refreshThread]);
  useRefreshOnSignIn(
    card?.kind === "grant" ||
      (card?.kind === "plan" && card.notices.some(({ kind }) => kind === "needs-grant")) ||
      page.page?.state === "unavailable",
    refreshAll,
  );
  const decide = actions.decide;
  const handleSignedIn = useCallback(
    ({ missingGrants }: { missingGrants: string[] }) => {
      const approval = afterGrant.current;
      afterGrant.current = null;
      const approved =
        approval?.card.kind === "grant"
          ? approval.accepted.filter((id) => !missingGrants.includes(id))
          : missingGrants.length === 0
            ? approval?.accepted
            : undefined;
      if (approval && approved && approved.length > 0)
        decide(approval.task, approval.card, approved);
      refreshAll();
    },
    [decide, refreshAll],
  );

  /** 点“开始”和打字同意走同一条路。返回还不能开始的原因。 */
  const approvePlan = (): string | null => {
    if (!task || card?.kind !== "plan") return null;
    const approval = planApproval(card, ticked);
    switch (approval.state) {
      case "ready":
        actions.decide(task, card, approval.accepted);
        return null;
      case "needs-grant": {
        const { connector, accountId, grants } = approval.grant;
        openSignIn(
          { connectorId: connector, accountId, grants },
          approval.isLast ? { task, card, accepted: approval.accepted } : null,
        );
        return null;
      }
      default:
        return text(`approve.${approval.state}`);
    }
  };

  /** 整句只是同意（“好的”“就这么改”）时，不当成新的要求去重做计划。返回要用户自己点按钮的原因。 */
  const approveInWords = (): string | null => {
    if (card?.kind !== "plan") return text("approve.useButtons");
    const approval = planApproval(card, ticked);
    const canStart = approval.state === "ready" || approval.state === "needs-grant";
    const reason = canStart ? approvalHint(card, ticked) : null;
    return reason
      ? text(`approve.${reason}`, { start: text(startLabelId(approval)) })
      : approvePlan();
  };

  const pageUndecided = usesPage && page.page?.state === "choose-account";
  const undoing = unfinished.some((item) => item.undoing && item.state !== "waiting");
  const canSend =
    !needsModel && !undoing && !pageUndecided && !(usesPage && page.status === "loading");
  const submit = async () => {
    const words = draft.trim();
    const chosen: AssistantSendInput["documents"] = [
      ...(usesPage && !inTask && page.ready && pageUrl ? [{ url: pageUrl }] : []),
      ...mentions.map(({ libraryId }) => ({ libraryId })),
    ];
    if (card && card.kind !== "question" && chosen.length === 0 && isApprovalText(words)) {
      showHint(approveInWords());
      setDraft("");
      return;
    }
    showHint(null);
    await composer.send(words, chosen);
  };

  useDockHeight(dock);
  useFloatingStatus(threadId, thread, actions);

  const placeholder = undoing
    ? "input.undoing"
    : card?.kind === "plan"
      ? "input.plan"
      : card?.kind === "question"
        ? "input.question"
        : task
          ? "input.running"
          : "input.placeholder";
  const failure =
    composer.failure && !needsModel ? workbenchFailureText(intl, composer.failure) : null;

  if (threads.issue?.kind === "unavailable")
    return <PanelEmpty icon={TriangleAlertIcon} title={text("failure.unavailable")} />;
  return (
    <section
      className="@container/assistant flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-foreground"
      aria-label={text("title")}
      data-testid={TID_ASSISTANT_PANE}
      data-thread-id={threadId ?? ""}
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
        {headerStart}
        {/* 对话有自己的标题，仍要一眼看出这一栏是文档助手。 */}
        <div className="min-w-0 flex-1">
          <p className="truncate text-ui-sm/4 text-foreground-subtle">{text("title")}</p>
          <h2 className="truncate text-ui-base/5 font-medium text-foreground">
            {thread?.title || text("thread.new")}
          </h2>
        </div>
        <ThreadMenu threads={threads} currentId={threadId} onSelect={openThread} />
        <PanelIconButton
          label={text("thread.new")}
          icon={MessageSquarePlusIcon}
          disabled={threadId === null}
          data-testid={TID_ASSISTANT_NEW_THREAD}
          onClick={() => openThread(null)}
        />
        {headerEnd}
      </header>
      {query.issue ? (
        <PanelNotice
          tone="warning"
          role="status"
          className="mx-3 mt-2 shrink-0"
          action={
            <Button type="button" variant="outline" onClick={() => void query.refresh()}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {thread ? text("thread.stale") : workbenchFailureText(intl, query.issue)}
        </PanelNotice>
      ) : null}
      {thread ? (
        <ThreadMessages
          thread={thread}
          actions={actions}
          canAsk={canSend && !composer.sending}
          onAsk={(words, documents) => void composer.send(words, documents)}
          onOpenDocument={onOpenDocument}
          reloadPageOf={reloadPageOf}
        />
      ) : threadId === null ? (
        <AssistantIntro
          model={modelRef ? choices.describe(modelRef).label : null}
          onChangeModel={() => setModelsOpen(true)}
          onExample={setDraft}
        />
      ) : (
        <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
          {query.loading ? intl.formatMessage({ id: "common.loading" }) : null}
        </p>
      )}
      <p className="sr-only" role="status">
        {card ? text("thread.cardWaiting") : null}
      </p>
      <div
        ref={dock}
        className={cn(
          "flex max-h-[80%] shrink-0 flex-col gap-2 bg-background p-2 *:mx-auto *:w-full *:max-w-3xl",
          presentation === "floating"
            ? // 收起时外面没有边框，展开时外面已经有了。
              "rounded-2xl border border-border in-data-[floating=expanded]:rounded-none in-data-[floating=expanded]:border-x-0 in-data-[floating=expanded]:border-b-0"
            : "border-t border-border",
        )}
        data-testid={TID_ASSISTANT_DOCK}
      >
        {unfinished.map((item) => (
          <TaskDock
            key={item.id}
            task={item}
            actions={actions}
            canAsk={canSend && !composer.sending}
            onAddDocument={({ libraryId, title }) =>
              void composer.send(text("question.add", { title: titleMark(title) }), [{ libraryId }])
            }
            onApprovePlan={() => showHint(approvePlan())}
            onGrant={(grant) =>
              openSignIn(
                { connectorId: grant.connector, accountId: grant.accountId, grants: grant.grants },
                { task: item, card: grant, accepted: grant.grants },
              )
            }
            onSignIn={openSignIn}
            onChooseModel={() => setModelsOpen(true)}
            onOpenThread={openThread}
            onOpenDocument={onOpenDocument}
            onReloadPage={reloadPageOf(item)}
          />
        ))}
        {needsModel ? (
          <PanelNotice
            tone="warning"
            className="shrink-0"
            action={
              <Button type="button" onClick={() => setModelsOpen(true)}>
                {text("model.choose")}
              </Button>
            }
          >
            {text("model.needed")}
          </PanelNotice>
        ) : null}
        {failure || cardHint ? (
          <p className="shrink-0 px-1 text-ui-sm text-warning-surface-foreground" role="alert">
            {failure ?? cardHint}
          </p>
        ) : null}
        <div className="shrink-0 px-1 empty:hidden">
          <PageStrip
            page={page}
            opening={pageUrl === null && onReloadPage !== null}
            task={task}
            usesPage={usesPage}
            mentions={mentions}
            onUsePage={(use) => setPageChoice(pageUrl ? { url: pageUrl, use } : null)}
            onRemoveMention={(id) =>
              setMentions(mentions.filter(({ libraryId }) => libraryId !== id))
            }
            onSignIn={openSignIn}
          />
        </div>
        <ComposerInput
          value={draft}
          placeholder={text(placeholder)}
          sending={composer.sending}
          disabled={!canSend}
          onChange={(value) => {
            showHint(null);
            composer.dismissFailure();
            setDraft(value);
          }}
          onSend={() => void submit()}
        />
      </div>
      <ConnectorSignIn request={signIn} onSucceeded={handleSignedIn} />
      {settings ? (
        <LibraryModelDialog
          open={modelsOpen}
          onOpenChange={setModelsOpen}
          settings={settings}
          onSaved={(overview) => {
            acceptLibrary(overview);
            composer.dismissFailure();
          }}
        />
      ) : null}
    </section>
  );
}
