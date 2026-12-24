import { useCallback, useMemo, useState } from "react";
import { InboxIcon, PlugIcon, TriangleAlertIcon } from "lucide-react";
import type { IInboxService } from "@mcode/services";
import type { InboxAccountState, InboxOverview } from "@mcode/shared";
import { TID_INBOX_PAGE, TID_INBOX_TAB, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  ConnectorSignIn,
  openConnectionsSettings,
  useConnectorsSummary,
  useMessagesCandidates,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, PanelEmpty } from "@/panel-kit/index.js";
import type { InboxPageProps } from "./contract.js";
import { InboxAccountsDialog, InboxReceivingButton } from "./InboxAccounts.js";
import { InboxAgentsTab } from "./InboxAgentsTab.js";
import { InboxConversationsTab } from "./InboxConversationsTab.js";
import { InboxDigestsTab } from "./InboxDigestsTab.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxMemory, type InboxTab } from "./inboxMemory.js";
import { InboxMessagesTab } from "./InboxMessagesTab.js";
import { InboxModelDialog } from "./InboxModelDialog.js";
import { useInboxOverview } from "./inboxOverviewStore.js";
import { InboxContext, type InboxPageContext } from "./inboxContext.js";
import { InboxRulesTab } from "./InboxRulesTab.js";
import { InboxSettingsTab } from "./InboxSettingsTab.js";
import { InboxSetup } from "./InboxSetup.js";
import { useConnectorText, useInboxText } from "./inboxText.js";
import { DEFAULT_CONVERSATION_FILTERS } from "./useConversations.js";
import { useInboxRules } from "./useInboxRules.js";
import { useInboxServices } from "./useInboxServices.js";

/**
 * 收件箱主视图。消息、草稿、发送状态和设置都归服务所有，这里只持有当前标签、筛选、选中项和弹窗。
 * 布局按容器宽度切换：48rem 以上列表与详情并排，窄的时候一次只显示一栏。
 */
export function InboxPage(props: InboxPageProps) {
  const { refresh } = useInboxOverview();
  const [signIn, setSignIn] = useState<ConnectorSignInRequest | null>(null);
  return (
    <>
      <InboxView {...props} onEnable={setSignIn} />
      {/* 开启成功后引导马上换成收件箱，登录窗口里可能还有要看的话，不能跟着没了。 */}
      <ConnectorSignIn request={signIn} onSucceeded={() => void refresh()} />
    </>
  );
}

/** 勾选过收消息，却一直没有拿到授权或没被管理员放行：没有收过，和没有开启一样。 */
function neverReceived({ completeUntil, issue }: InboxAccountState): boolean {
  return (
    completeUntil === null &&
    (issue?.code === "permission-missing" || issue?.code === "blocked-by-admin")
  );
}

function InboxView({
  onEnable,
  ...props
}: InboxPageProps & { onEnable: (request: ConnectorSignInRequest) => void }) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { inbox } = useInboxServices();
  const { state, refresh, accept } = useInboxOverview();
  const candidates = useMessagesCandidates();
  const ready = state.status === "ready" ? state.overview : null;
  const notEnabled = ready !== null && ready.accounts.every(neverReceived);
  // 手机上开启不了；账号都没有真正收过时，电脑上才给引导。
  const setup = notEnabled && (candidates.length > 0 || props.isWebRemoteControl);

  if (inbox && ready && ready.accounts.length > 0 && !setup) {
    return <InboxWorkspace {...props} service={inbox} overview={ready} onOverviewChange={accept} />;
  }
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background" data-testid={TID_INBOX_PAGE}>
      {ready && candidates.length > 0 && setup ? (
        <InboxSetup candidates={candidates} settings={ready.settings} onEnable={onEnable} />
      ) : ready && setup ? (
        <PanelEmpty
          icon={InboxIcon}
          title={text("page.notEnabled")}
          description={text("page.notEnabledDescription")}
        />
      ) : state.status === "loading" ? (
        <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : state.status === "failed" ? (
        <PanelEmpty icon={TriangleAlertIcon} title={text("page.loadFailed")}>
          <p className="text-ui-sm text-foreground-subtle">
            <InboxIssueText issue={state.issue} />
          </p>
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
      ) : state.status === "unavailable" ? (
        <PanelEmpty
          icon={InboxIcon}
          title={text("page.unavailable")}
          description={text("page.unavailableDescription")}
        />
      ) : (
        <PanelEmpty
          icon={InboxIcon}
          title={text("page.noAccounts")}
          description={text("page.noAccountsDescription")}
        >
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="mt-1"
            onClick={openConnectionsSettings}
          >
            <PlugIcon data-icon="inline-start" aria-hidden="true" />
            {text("page.connect")}
          </Button>
        </PanelEmpty>
      )}
    </div>
  );
}

function InboxWorkspace({
  service,
  overview,
  onOverviewChange,
  isDesktop = false,
  isWebRemoteControl: remote = false,
  onOpenLibraryDocument,
  onUseInNewTask,
}: InboxPageProps & {
  service: IInboxService;
  overview: InboxOverview;
  onOverviewChange: (overview: InboxOverview) => void;
}) {
  const text = useInboxText();
  const connectorText = useConnectorText();
  const services = useInboxServices();
  // 手机上只能看消息、改草稿和确认发送。
  const settingsService = remote ? null : services.settings;
  const agents = remote ? null : services.agents;
  const { nameOf } = useConnectorsSummary();
  const ruleList = useInboxRules(settingsService);
  const stoppedRules = ruleList.data?.filter((rule) => rule.stopped !== null).length ?? 0;
  const [storedTab, setTab] = useInboxMemory("tab", "messages");
  const [, setConversationFilters] = useInboxMemory("conversations", DEFAULT_CONVERSATION_FILTERS);
  const [dialog, setDialog] = useState<"model" | "accounts" | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  const [itemId, setItemId] = useInboxMemory("item", null);
  const { settings, accounts } = overview;
  const tabs = useMemo<readonly InboxTab[]>(
    () =>
      settingsService
        ? [
            "messages",
            "digests",
            "conversations",
            "rules",
            ...(agents && settings.agentChats ? (["agents"] as const) : []),
            "settings",
          ]
        : ["messages", "digests"],
    [agents, settingsService, settings.agentChats],
  );
  // 关掉“问智能体”之后，原来停在的标签可能已经没有了。
  const tab = tabs.includes(storedTab) ? storedTab : "messages";

  const context = useMemo<InboxPageContext>(() => {
    const generic = text("product.generic");
    return {
      service,
      overview,
      acceptOverview: onOverviewChange,
      isDesktop,
      remote,
      hasModel: settings.model !== null,
      productName: (connectorId) => {
        const title = accounts.find(
          (account) => account.connectorId === connectorId && account.connectorTitle,
        )?.connectorTitle;
        if (title) return connectorText(title);
        const known = nameOf(connectorId);
        // 查不到时返回的是编号，不能给用户看。
        return known === connectorId ? generic : known;
      },
      accountOf: (accountId) => accounts.find((account) => account.accountId === accountId) ?? null,
      showTab: setTab,
      showItem: (id) => {
        setItemId(id);
        setTab("messages");
      },
      chooseModel: () => setDialog("model"),
      showUnreadable: (accountId) => {
        setConversationFilters({ show: "unreadable", accountId, query: "" });
        setTab("conversations");
      },
      onOpenLibraryDocument,
      onUseInNewTask,
    };
  }, [
    accounts,
    connectorText,
    isDesktop,
    nameOf,
    onOpenLibraryDocument,
    onOverviewChange,
    onUseInNewTask,
    overview,
    remote,
    service,
    setConversationFilters,
    setItemId,
    setTab,
    settings.model,
    text,
  ]);

  const panel = "flex min-h-0 min-w-0 flex-1 data-[state=inactive]:hidden";
  return (
    <InboxContext.Provider value={context}>
      <div
        className="@container/inbox relative flex h-full min-h-0 flex-1 flex-col bg-background text-foreground"
        data-testid={TID_INBOX_PAGE}
      >
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as InboxTab)}
          className="min-h-0 flex-1 flex-col"
        >
          <header
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-4 py-3 @xl/inbox:px-6",
              // 窄屏打开一件事后，地方留给对话和回复；返回列表时标签还在。
              tab === "messages" && itemId && "@max-3xl/inbox:hidden",
            )}
          >
            {/* 手机外壳已经有标题了。 */}
            {remote ? null : (
              <h1 className="text-ui-lg font-semibold text-foreground">{text("nav.title")}</h1>
            )}
            <TabsList
              variant="line"
              className="flex-wrap justify-start gap-1 p-0 group-data-horizontal/tabs:h-auto"
              aria-label={text("nav.title")}
            >
              {tabs.map((value) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="h-8 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover after:hidden"
                  data-testid={testId(TID_INBOX_TAB, value)}
                >
                  {text(`tab.${value}`)}
                  {value === "agents" ? <PanelChip>{text("experimental")}</PanelChip> : null}
                  {value === "rules" && stoppedRules > 0 ? (
                    <PanelChip tone="warning">
                      {text("tab.rulesStopped", { count: stoppedRules })}
                    </PanelChip>
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="ml-auto min-w-0">
              <InboxReceivingButton onClick={() => setDialog("accounts")} />
            </div>
          </header>
          {/* 消息页一直挂着：切到别的标签再回来，列表不用重读，滚动位置也还在。 */}
          <TabsContent value="messages" forceMount className={panel}>
            <InboxMessagesTab active={tab === "messages"} />
          </TabsContent>
          <TabsContent value="digests" className={panel}>
            <InboxDigestsTab />
          </TabsContent>
          {settingsService ? (
            <>
              <TabsContent value="conversations" className={panel}>
                <InboxConversationsTab />
              </TabsContent>
              <TabsContent value="rules" className={panel}>
                <InboxRulesTab service={settingsService} list={ruleList} />
              </TabsContent>
              {agents && settings.agentChats ? (
                <TabsContent value="agents" className={panel}>
                  <InboxAgentsTab agents={agents} />
                </TabsContent>
              ) : null}
              <TabsContent value="settings" className={panel}>
                <InboxSettingsTab service={settingsService} />
              </TabsContent>
            </>
          ) : null}
        </Tabs>
        <InboxAccountsDialog open={dialog === "accounts"} onClose={closeDialog} />
        {settingsService ? (
          <InboxModelDialog
            service={settingsService}
            open={dialog === "model"}
            onClose={closeDialog}
          />
        ) : null}
      </div>
    </InboxContext.Provider>
  );
}
