import { Blocks, Bookmark, CalendarClock, Inbox, Library } from "lucide-react";
import { memo } from "react";
import { TID_AUTOMATIONS_OPEN, TID_INBOX_OPEN, TID_LIBRARY_OPEN } from "@mcode/shared/test-ids";
import type { ProjectSidebarProps } from "@/project-sidebar/contract.js";
import { Button } from "@/components/ui/button.js";
import { NewTaskButtonGroup } from "@/NewTaskButtonGroup.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { WebRemoteControlDeviceHeader } from "@/web-remote-control/WebRemoteControlDeviceHeader.js";
import { NavPrimarySlot } from "@/extension-slots/index.js";

/** 顶部导航只展示 Shell 的选中状态，路由仍由 Shell 唯一持有。 */
// 展开偏好会更新侧栏父组件；导航按原 props 和稳定命令隔离，避免无关菜单跟随渲染。
export const ProjectSidebarNavigation = memo(function ProjectSidebarNavigation({
  props,
  onCreate,
}: {
  props: Pick<
    ProjectSidebarProps,
    | "isWebRemoteControl"
    | "onOpenAutomations"
    | "automationsActive"
    | "onOpenPluginStore"
    | "pluginStoreActive"
    | "onOpenFavorites"
    | "favoritesActive"
    | "onOpenLibrary"
    | "libraryActive"
    | "onOpenInbox"
    | "inboxActive"
    | "inboxUnreadCount"
    | "webRemoteControlWorkspaceSwitcher"
    | "navPrimarySlot"
    | "workspacePath"
    | "workspaceIdentity"
    | "workspaceRemoteSessionId"
  >;
  onCreate(): void;
}) {
  const { intl } = useMcodeIntl();
  const deviceNavigation = props.webRemoteControlWorkspaceSwitcher?.deviceNavigation;
  const inboxUnread = props.inboxUnreadCount ?? 0;
  return (
    <div
      data-testid="sidebar-primary-navigation"
      className={`flex flex-col gap-1 px-2 py-3 ${props.isWebRemoteControl && !deviceNavigation ? "max-md:pt-11" : ""}`}
    >
      {/* Relay V2 远控：当前电脑是项目与任务的上一级，放在导航首行；手机端占用原顶部留白。 */}
      {deviceNavigation ? <WebRemoteControlDeviceHeader navigation={deviceNavigation} /> : null}
      <NewTaskButtonGroup onCreateTask={onCreate} />
      {/* 远控主视图会把自动化和插件市场重置为聊天；入口必须一同隐藏，避免点击无效。 */}
      {!props.isWebRemoteControl && props.onOpenAutomations ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.automationsActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.automationsActive ?? false}
          data-testid={TID_AUTOMATIONS_OPEN}
          // 点击事件不能进入业务导航的可选 automationId 参数。
          onClick={() => props.onOpenAutomations?.()}
        >
          <CalendarClock className="size-4" />
          {intl.formatMessage({ id: "workspace.openScheduledSettings" })}
        </Button>
      ) : null}
      {!props.isWebRemoteControl ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.pluginStoreActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.pluginStoreActive ?? false}
          data-testid="plugin-store-sidebar-open"
          onClick={() => props.onOpenPluginStore?.()}
        >
          <Blocks className="size-4" />
          {intl.formatMessage({ id: "workspace.openPluginsSettings" })}
        </Button>
      ) : null}
      {!props.isWebRemoteControl && props.onOpenFavorites ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.favoritesActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.favoritesActive ?? false}
          data-testid="favorites-sidebar-open"
          onClick={() => props.onOpenFavorites?.()}
        >
          <Bookmark className="size-4" />
          {intl.formatMessage({ id: "favorites.sidebar.open" })}
        </Button>
      ) : null}
      {!props.isWebRemoteControl && props.onOpenLibrary ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.libraryActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.libraryActive ?? false}
          data-testid={TID_LIBRARY_OPEN}
          onClick={() => props.onOpenLibrary?.()}
        >
          <Library className="size-4" />
          {intl.formatMessage({ id: "library.nav.title" })}
        </Button>
      ) : null}
      {/* 手机远控唯一保留的主视图入口：能不能用由 Shell 判断，不能用时不传 onOpenInbox。 */}
      {props.onOpenInbox ? (
        <Button
          variant="ghost"
          size="lg"
          className={`w-full justify-start gap-2 ${props.inboxActive ? "bg-selected text-foreground" : ""}`}
          aria-pressed={props.inboxActive ?? false}
          aria-label={
            inboxUnread > 0
              ? intl.formatMessage({ id: "inbox.nav.unread" }, { count: inboxUnread })
              : undefined
          }
          data-testid={TID_INBOX_OPEN}
          onClick={() => props.onOpenInbox?.()}
        >
          <Inbox className="size-4" />
          <span className="min-w-0 flex-1 truncate text-left">
            {intl.formatMessage({ id: "inbox.nav.title" })}
          </span>
          {inboxUnread > 0 ? (
            <span
              aria-hidden="true"
              className="inline-flex h-4 shrink-0 items-center rounded-sm bg-tag px-1 text-ui-xs font-medium tabular-nums"
            >
              {inboxUnread > 99 ? "99+" : inboxUnread}
            </span>
          ) : null}
        </Button>
      ) : null}
      {/* 扩展导航条目（nav.primary）：手机远控与「插件市场」一同隐藏；逻辑都在 extension-slots。 */}
      {!props.isWebRemoteControl && props.navPrimarySlot ? (
        <NavPrimarySlot
          workspacePath={props.workspacePath}
          {...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {})}
          {...(props.workspaceRemoteSessionId
            ? { workspaceRemoteSessionId: props.workspaceRemoteSessionId }
            : {})}
          {...props.navPrimarySlot}
        />
      ) : null}
    </div>
  );
});
