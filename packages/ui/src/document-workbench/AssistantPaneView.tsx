import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquarePlusIcon, TriangleAlertIcon } from "lucide-react";
import {
  ASSISTANT_LIMITS,
  isApprovalText,
  type AssistantSendInput,
  type AssistantTask,
} from "@mcode/shared";
import {
  TID_ASSISTANT_DOCK,
  TID_ASSISTANT_NEW_THREAD,
  TID_ASSISTANT_PANE,
  TID_ASSISTANT_UNFINISHED,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ConnectorSignIn } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { LibraryModelDialog, useLibraryModelChoices, useLibraryOverview } from "@/library/index.js";
import { PanelEmpty, PanelIconButton, PanelNotice } from "@/panel-kit/index.js";
import { useConversationPanePresentation } from "@/side-pane-full-view/index.js";
import { AssistantIntro } from "./AssistantIntro.js";
import { signedOutOf, usePageDocument, useRefreshOnSignOut } from "./assistantPages.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ComposerInput } from "./ComposerInput.js";
import type { DocumentAssistantPaneProps } from "./contract.js";
import { usePageNotice } from "./pageNotice.js";
import { isPageInTask, PageStrip, targetsOf } from "./PageStrip.js";
import { approvalHint, planApproval, startLabelId } from "./planApproval.js";
import { TaskDock } from "./TaskDock.js";
import { waitsForSignIn } from "./stoppedAccount.js";
import { ThreadMenu, useThreadList } from "./ThreadMenu.js";
import { ThreadMessages } from "./ThreadMessages.js";
import { usePageThread } from "./usePageThread.js";
import { unfinishedTasks, useAssistantThread, useRefreshOnSignIn } from "./useAssistantThread.js";
import { useComposer } from "./useComposer.js";
import { useDockHeight, useFloatingStatus } from "./useFloatingStatus.js";
import { useContinuations } from "./useContinuations.js";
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

/** 会话。任务、计划和结果都归服务所有，这里只有正在写的话、勾选和当前是哪一段对话。 */
export function AssistantPaneView({
  pageUrl,
  pageSigningIn = false,
  onOpenDocument,
  onReloadPage,
  headerStart,
  headerEnd,
}: DocumentAssistantPaneProps) {
  const { intl } = useMcodeIntl();
  const { text, count, title: titleMark } = useWorkbenchText();
  const { documents } = useWorkbenchServices();
  const { presentation } = useConversationPanePresentation();
  const dock = useRef<HTMLDivElement>(null);

  const threads = useThreadList();
  const {
    threadId,
    openThread,
    unfinished: unfinishedThread,
    choosing,
  } = usePageThread(pageUrl, threads);
  const query = useAssistantThread(threadId);
  const thread = query.data;
  const [pageChoice, setPageChoice] = useWorkbenchMemory("pageChoice", null);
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
  useRefreshOnSignOut(page);
  const targets = targetsOf(task);
  const inTask = isPageInTask(task, page);
  // 网页已经换到别的文档时，刷新它没有用。
  const reloadPageOf = (item: AssistantTask) => (isPageInTask(item, page) ? onReloadPage : null);
  const usesPage =
    pageChoice !== null && pageChoice.url === pageUrl ? pageChoice.use : targets.length === 0;
  const pageLibraryId = page.ready?.document.libraryId ?? null;
  // 只能参考的也算打开过。
  const reference = page.page?.state === "unavailable" ? page.page.reference : undefined;
  const openedId = pageLibraryId ?? reference?.libraryId ?? null;
  useEffect(() => {
    if (!documents || !openedId) return;
    documents
      .noteOpened({ libraryId: openedId })
      .catch((error: unknown) => reportWorkbenchFailure("note-opened", error));
  }, [documents, openedId]);

  const { state: library, accept: acceptLibrary } = useLibraryOverview();
  const settings = library.overview?.settings ?? null;
  const [modelsOpen, setModelsOpen] = useState(false);
  const modelRef = settings?.answerModel ?? settings?.readerModel ?? null;
  const choices = useLibraryModelChoices(threadId === null && modelRef !== null);
  const needsModel =
    settings?.readerModel === null ||
    (composer.failure?.kind === "model" && composer.failure.code === "model-not-selected");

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
  // 停在登录页的网页和刚才的登录可能共用一份，重新打开要看的那一篇，不用再扫一次码。
  const handleSignedIn = () => {
    composer.dismissFailure();
    refreshAll();
    if (pageSigningIn) onReloadPage?.();
  };
  const signIn = useContinuations({ thread, actions, composer, refresh: handleSignedIn });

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
        const { accepted, isLast } = approval;
        const start = (missing: readonly string[]) => {
          if (missing.length === 0) actions.decide(task, card, accepted);
        };
        signIn.open(
          { connectorId: connector, accountId, grants },
          isLast ? { readsOnly: false, run: start } : null,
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

  const notice = usePageNotice({
    page,
    signingIn: pageSigningIn,
    referenced: [...mentions, ...(task?.documents ?? [])],
    onSignIn: (request) => signIn.signInForPage(task, request),
    onReference: (document) => setMentions([...mentions, document]),
  });
  const signedOut = signedOutOf(page);
  // 停住的卡片已经写着登录失效、给了“重新登录”。
  const saidOnCard =
    signedOut !== null && unfinished.some((item) => waitsForSignIn(item, signedOut));
  // 开场写着原因、模型和按钮时，输入框上面不再说一遍；浮窗收起时看不见开场，还是写在这里。
  const introShown = threadId === null;
  const introRepeats = introShown ? "in-data-[floating=expanded]:hidden" : undefined;
  const isDocked = presentation === "docked";

  const pageUndecided = usesPage && page.page?.state === "choose-account";
  const undoing = unfinished.some((item) => item.undoing && item.state !== "waiting");
  const canSend =
    !needsModel &&
    !undoing &&
    !choosing &&
    !pageUndecided &&
    !(usesPage && page.status === "loading");
  /** 开场的问题问的是网页里这一篇，所以一定带上它。 */
  const ask = async (question: string) => {
    if (!pageUrl) return;
    const documents = [{ url: pageUrl }, ...mentions.map(({ libraryId }) => ({ libraryId }))];
    if (await composer.send(question, documents)) setMentions([]);
  };
  const canName = page.ready !== null || signedOut !== null;
  const submit = async () => {
    const words = draft.trim();
    const chosen: AssistantSendInput["documents"] = [
      ...(usesPage && !inTask && canName && pageUrl ? [{ url: pageUrl }] : []),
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
          : usesPage && page.ready
            ? "input.askDocument"
            : "input.placeholder";
  const failure =
    composer.failure && !needsModel ? workbenchFailureText(intl, composer.failure) : null;
  const extraChars = draft.trim().length - ASSISTANT_LIMITS.textChars;
  const tooLong =
    extraChars > 0
      ? text("input.tooLong", {
          limit: count(ASSISTANT_LIMITS.textChars),
          count: count(extraChars),
        })
      : null;
  const problem = failure ?? tooLong ?? cardHint;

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
          <p className="truncate text-ui-sm/4 text-foreground-subtle">
            {[text("title"), thread?.document && titleMark(thread.document)]
              .filter(Boolean)
              .join(" · ")}
          </p>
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
      {/* 换了文档就开新对话；没做完的那段留着，从这里回去。 */}
      {introShown && unfinishedThread ? (
        <PanelNotice
          tone="neutral"
          className={cn("mx-3 mt-2 shrink-0", CARD_FOCUS_CLASS)}
          data-testid={TID_ASSISTANT_UNFINISHED}
          action={
            <Button type="button" variant="outline" onClick={() => openThread(unfinishedThread.id)}>
              {text("notice.openThread")}
            </Button>
          }
        >
          {unfinishedThread.document
            ? text("thread.unfinishedIn", {
                document: titleMark(unfinishedThread.document),
                title: unfinishedThread.title,
              })
            : text("thread.unfinished", { title: unfinishedThread.title })}
        </PanelNotice>
      ) : null}
      {thread ? (
        <ThreadMessages
          thread={thread}
          actions={actions}
          canAsk={canSend && !composer.sending}
          onAsk={(words, documents) => void composer.send(words, documents)}
          onGrant={signIn.readUngranted}
          onOpenDocument={onOpenDocument}
          reloadPageOf={reloadPageOf}
        />
      ) : introShown ? (
        <AssistantIntro
          title={page.ready?.document.title ?? null}
          notice={notice}
          model={modelRef ? choices.describe(modelRef).label : null}
          reader={
            pageLibraryId && settings?.readerModel
              ? choices.describe(settings.readerModel).label
              : null
          }
          isFirstTime={threads.data?.length === 0}
          needsModel={needsModel}
          canAsk={canSend && !composer.sending}
          canEdit={page.ready?.canEdit !== "no"}
          onAsk={(question) => void ask(question)}
          onExample={setDraft}
          onChangeModel={() => setModelsOpen(true)}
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
          !isDocked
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
            onGrant={(grant) => signIn.grantCard(item, grant)}
            onReadUngranted={signIn.readUngranted}
            onGrantAndResume={(request) => signIn.grantAndResume(item, request)}
            onSignIn={(request) => signIn.signInAndResume(item, request)}
            onChooseModel={() => setModelsOpen(true)}
            onOpenThread={openThread}
            onOpenDocument={onOpenDocument}
            onReloadPage={reloadPageOf(item)}
          />
        ))}
        {needsModel && !(introShown && isDocked && page.ready) ? (
          <PanelNotice
            tone="warning"
            className={cn("shrink-0", page.ready && introRepeats)}
            action={
              <Button type="button" onClick={() => setModelsOpen(true)}>
                {text("model.choose")}
              </Button>
            }
          >
            {text("model.needed")}
          </PanelNotice>
        ) : null}
        {problem ? (
          <p className="shrink-0 px-1 text-ui-sm text-warning-surface-foreground" role="alert">
            {problem}
          </p>
        ) : null}
        <div className={cn("shrink-0 px-1 empty:hidden", CARD_FOCUS_CLASS)}>
          <PageStrip
            page={page}
            notice={saidOnCard || (introShown && isDocked) ? null : notice}
            noticeClassName={introRepeats}
            task={task}
            usesPage={usesPage}
            mentions={mentions}
            onUsePage={(use) => setPageChoice(pageUrl ? { url: pageUrl, use } : null)}
            onRemoveMention={(id) =>
              setMentions(mentions.filter(({ libraryId }) => libraryId !== id))
            }
          />
        </div>
        <ComposerInput
          value={draft}
          placeholder={text(placeholder)}
          sending={composer.sending}
          tooLong={tooLong !== null}
          disabled={!canSend}
          onChange={(value) => {
            showHint(null);
            composer.dismissFailure();
            setDraft(value);
          }}
          onSend={() => void submit()}
        />
      </div>
      <ConnectorSignIn request={signIn.request} onSucceeded={signIn.handleSucceeded} />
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
