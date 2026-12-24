import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  FileUpIcon,
  FolderUpIcon,
  LibraryIcon,
  SparklesIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { LIBRARY_ANSWERS_BROADCAST_CHANNEL } from "@mcode/services";
import { LIBRARY_FILE_ACCEPT, type LibraryOverview } from "@mcode/shared";
import {
  TID_LIBRARY_FILE_INPUT,
  TID_LIBRARY_IMPORT_FILES,
  TID_LIBRARY_IMPORT_FOLDERS,
  TID_LIBRARY_MODELS,
  TID_LIBRARY_PAGE,
  TID_LIBRARY_TAB,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty } from "@/panel-kit/index.js";
import type { LibraryPageProps, LibraryTab } from "./contract.js";
import { buildRuleDraft } from "./libraryAnswerText.js";
import { LibraryAnswersTab } from "./LibraryAnswersTab.js";
import { LibraryDocumentsTab } from "./LibraryDocumentsTab.js";
import { LibraryDropZone } from "./LibraryDropZone.js";
import { libraryIssueText } from "./libraryErrors.js";
import { LibraryImportStatus } from "./LibraryImportStatus.js";
import { LibraryModelDialog } from "./LibraryModelDialog.js";
import { LibraryOriginalPanel, type LibraryOriginalTarget } from "./LibraryOriginalPanel.js";
import { useLibraryOverview } from "./libraryOverviewStore.js";
import { useRememberedState } from "./libraryPageMemory.js";
import { LibraryRuleDialog, type LibraryRuleDraft } from "./LibraryRuleDialog.js";
import { LibraryRulesTab } from "./LibraryRulesTab.js";
import { LibrarySetupGuide } from "./LibrarySetupGuide.js";
import { LibraryUploadNotice } from "./LibraryUploadNotice.js";
import { NO_LIBRARY_FILTERS, type LibraryDocumentFilters } from "./useLibraryDocuments.js";
import { useLibraryImport } from "./useLibraryImport.js";
import { useLibraryQuery } from "./useLibraryQuery.js";
import { useLibraryServices } from "./useLibraryServices.js";

const TABS: readonly LibraryTab[] = ["documents", "answers", "rules"];

/**
 * 资料库主视图。文档、对话和设置都归服务所有，这里只持有当前标签、筛选、选中项和弹窗。
 * 布局按容器宽度切换：48rem 以上列表与详情并排，64rem 以上原文侧栏也并排。
 */
export function LibraryPage({
  isDesktop = false,
  target = null,
  workbench = null,
  renderRead,
  renderAiChanges,
}: LibraryPageProps) {
  const { intl } = useMcodeIntl();
  const { state, refresh, accept } = useLibraryOverview();

  if (state.status === "ready")
    return (
      <LibraryWorkspace
        overview={state.overview}
        isDesktop={isDesktop}
        target={target}
        workbench={workbench}
        renderRead={renderRead}
        renderAiChanges={renderAiChanges}
        onOverviewChange={accept}
      />
    );
  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col bg-background"
      data-testid={TID_LIBRARY_PAGE}
    >
      {state.status === "loading" ? (
        <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : state.status === "unavailable" ? (
        <PanelEmpty
          icon={LibraryIcon}
          title={intl.formatMessage({ id: "library.page.unavailable" })}
          description={intl.formatMessage({ id: "library.page.unavailableDescription" })}
        />
      ) : (
        <PanelEmpty icon={TriangleAlertIcon} title={libraryIssueText(intl, state.issue)}>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="mt-1"
            onClick={() => void refresh()}
          >
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        </PanelEmpty>
      )}
    </div>
  );
}

function LibraryWorkspace({
  overview,
  isDesktop,
  target,
  workbench,
  renderRead,
  renderAiChanges,
  onOverviewChange,
}: Required<Pick<LibraryPageProps, "isDesktop" | "target" | "workbench">> &
  Pick<LibraryPageProps, "renderRead" | "renderAiChanges"> & {
    overview: LibraryOverview;
    onOverviewChange: (overview: LibraryOverview) => void;
  }) {
  const { intl } = useMcodeIntl();
  const { answers } = useLibraryServices();
  const imports = useLibraryImport();
  const fileInput = useRef<HTMLInputElement>(null);
  const [handledTarget, setHandledTarget] = useRememberedState<LibraryPageProps["target"]>(
    "handled-target",
    null,
  );
  const [rememberedTab, setTab] = useRememberedState<LibraryTab>("tab", "documents");
  const tabs = workbench ? [...TABS, "workbench" as const] : TABS;
  const tab = tabs.includes(rememberedTab) ? rememberedTab : "documents";
  const [filters, setFilters] = useState<LibraryDocumentFilters>(NO_LIBRARY_FILTERS);
  const [documentId, setDocumentId] = useRememberedState<string | null>("document", null);
  const [conversationId, setConversationId] = useRememberedState<string | null>(
    "conversation",
    null,
  );
  const [original, setOriginal] = useState<LibraryOriginalTarget | null>(null);
  const [ruleDraft, setRuleDraft] = useState<LibraryRuleDraft | null>(null);
  const [modelsOpen, setModelsOpen] = useState(false);

  const loadConversations = useMemo(
    () => (answers ? () => answers.listConversations() : null),
    [answers],
  );
  const conversations = useLibraryQuery(loadConversations, {
    channel: LIBRARY_ANSWERS_BROADCAST_CHANNEL,
    active: true,
  });

  // 每次跳转只定位一次，之后用户自己切走、或离开再回来，都不会被拉回来。
  useLayoutEffect(() => {
    if (!target || target === handledTarget) return;
    setHandledTarget(target);
    setOriginal(null);
    setTab(target.tab);
    if (target.tab === "documents") setDocumentId(target.documentId ?? null);
    if (target.attention)
      setFilters({ ...NO_LIBRARY_FILTERS, status: "attention", source: target.attention });
    if (target.tab === "answers") setConversationId(target.conversationId ?? null);
  }, [handledTarget, setConversationId, setDocumentId, setHandledTarget, setTab, target]);

  const showTab = (next: LibraryTab) => {
    setOriginal(null);
    setTab(next);
  };
  const showDocument = (id: string | null) => {
    setOriginal(null);
    setTab("documents");
    setDocumentId(id);
  };
  const showDocuments = (wanted: Partial<LibraryDocumentFilters>) => {
    setFilters({ ...NO_LIBRARY_FILTERS, ...wanted });
    showDocument(null);
  };
  const openModels = () => setModelsOpen(true);
  const chooseFiles = () => fileInput.current?.click();
  const chooseFolders = isDesktop ? () => void imports.importFolders() : null;
  const closeOriginal = useCallback(() => setOriginal(null), []);

  const hasModel = overview.settings.readerModel !== null;
  const hasDocuments = overview.counts.total > 0;
  // 对话还没读到时按已经问过处理，避免引导闪一下。
  const hasAsked = conversations.data === null || conversations.data.length > 0;
  const guide =
    hasModel && hasDocuments && hasAsked ? null : (
      <LibrarySetupGuide
        hasModel={hasModel}
        hasDocuments={hasDocuments}
        hasAsked={hasDocuments && hasAsked}
        importing={imports.running}
        onOpenModels={openModels}
        onImportFiles={chooseFiles}
        onImportFolders={chooseFolders}
        onAsk={() => showTab("answers")}
      />
    );

  const tabContent = "flex min-h-0 min-w-0 flex-1 data-[state=inactive]:hidden";
  return (
    <LibraryDropZone
      className="@container/library relative flex h-full min-h-0 flex-1 flex-col bg-background text-foreground"
      data-testid={TID_LIBRARY_PAGE}
      onDropFiles={imports.importDrop}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        accept={LIBRARY_FILE_ACCEPT}
        data-testid={TID_LIBRARY_FILE_INPUT}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // 清空后，再次选择同一批文件也会触发 change。
          event.target.value = "";
          if (files.length > 0) imports.importDrop({ files, folders: [] });
        }}
      />
      <Tabs
        value={tab}
        onValueChange={(value) => showTab(value as LibraryTab)}
        className="min-h-0 flex-1 flex-col"
      >
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3 @xl/library:px-6">
          <h1 className="text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "library.page.title" })}
          </h1>
          <TabsList
            variant="line"
            className="h-8 gap-1 p-0"
            aria-label={intl.formatMessage({ id: "library.page.title" })}
          >
            {tabs.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                className="h-8 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover after:hidden"
                data-testid={testId(TID_LIBRARY_TAB, value)}
              >
                {intl.formatMessage({ id: `library.tab.${value}` })}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={imports.running}
              data-testid={TID_LIBRARY_IMPORT_FILES}
              onClick={chooseFiles}
            >
              <FileUpIcon data-icon="inline-start" aria-hidden="true" />
              {intl.formatMessage({ id: "library.import.files" })}
            </Button>
            {chooseFolders ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={imports.running}
                data-testid={TID_LIBRARY_IMPORT_FOLDERS}
                onClick={chooseFolders}
              >
                <FolderUpIcon data-icon="inline-start" aria-hidden="true" />
                {intl.formatMessage({ id: "library.import.folders" })}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="lg"
              data-testid={TID_LIBRARY_MODELS}
              onClick={openModels}
            >
              <SparklesIcon data-icon="inline-start" aria-hidden="true" />
              {intl.formatMessage({ id: "library.page.models" })}
            </Button>
          </div>
        </header>
        <LibraryImportStatus
          state={imports.state}
          onCancel={imports.cancel}
          onDismiss={imports.dismiss}
        />
        <div className="relative flex min-h-0 flex-1">
          {/* 原文盖住内容时，被盖住的按钮也不能再用 Tab 键走到。 */}
          <div className={cn("flex min-w-0 flex-1", original && "@max-3xl/library:invisible")}>
            <TabsContent value="documents" forceMount className={tabContent}>
              <LibraryDocumentsTab
                active={tab === "documents"}
                overview={overview}
                filters={filters}
                selectedId={documentId}
                guide={guide}
                onFiltersChange={setFilters}
                onSelect={showDocument}
                onOpenModels={openModels}
                onOpenOriginal={setOriginal}
                renderRead={renderRead}
                renderAiChanges={renderAiChanges}
              />
            </TabsContent>
            <TabsContent value="answers" forceMount className={tabContent}>
              <LibraryAnswersTab
                active={tab === "answers"}
                overview={overview}
                conversations={conversations}
                conversationId={conversationId}
                onConversationChange={(id) => {
                  setOriginal(null);
                  setConversationId(id);
                }}
                onAsked={(from, to) => setConversationId((id) => (id === from ? to : id))}
                onOpenOriginal={setOriginal}
                onShowDocuments={showDocuments}
                onOpenModels={openModels}
                onSaveRule={(turn) =>
                  setRuleDraft({ ruleId: null, text: buildRuleDraft(turn, intl) })
                }
              />
            </TabsContent>
            <TabsContent value="rules" forceMount className={tabContent}>
              <LibraryRulesTab
                overview={overview}
                onEdit={setRuleDraft}
                onChanged={onOverviewChange}
              />
            </TabsContent>
            {/* 对话和没写完的话由它自己记着，不看时不用留着读取。 */}
            {workbench ? (
              <TabsContent value="workbench" className={tabContent}>
                {workbench}
              </TabsContent>
            ) : null}
          </div>
          {original ? (
            <LibraryOriginalPanel
              target={original}
              onClose={closeOriginal}
              onOpenDocument={tab === "documents" ? null : showDocument}
            />
          ) : null}
        </div>
      </Tabs>
      <LibraryModelDialog
        open={modelsOpen}
        onOpenChange={setModelsOpen}
        settings={overview.settings}
        onSaved={onOverviewChange}
      />
      <LibraryUploadNotice
        count={imports.pendingUploadCount}
        storageDir={overview.storageDir}
        onConfirm={imports.confirmUpload}
        onCancel={imports.cancelUpload}
      />
      <LibraryRuleDialog
        draft={ruleDraft}
        onClose={() => setRuleDraft(null)}
        onSaved={onOverviewChange}
      />
    </LibraryDropZone>
  );
}
