import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  TID_ASSISTANT_INPUT,
  TID_COMPANY_SITE_OPEN_WORKBENCH,
  TID_COMPANY_SITE_READ,
  TID_SIDE_PANE_FULL_VIEW_TOGGLE,
} from "@mcode/shared/test-ids";
import type { WorkspaceMainView } from "@/app-shell/types.js";
import { pickCompanySiteTabId, type CompanySiteWorkbenchEntry } from "@/company-sites/index.js";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import type { WorkspaceSidePaneState } from "@/lib/workspaceSidePane.js";
import {
  useSidePaneFullView,
  WORKBENCH_EDIT_ENTER_STATE,
  WORKBENCH_READ_ENTER_STATE,
} from "@/side-pane-full-view/index.js";
import type { DocumentWorkbenchView } from "./contract.js";

const ENTER_STATES = { read: WORKBENCH_READ_ENTER_STATE, edit: WORKBENCH_EDIT_ENTER_STATE };
/** 用键盘进来以后焦点在哪里，出去时回到哪个按钮。 */
const ENTERED_FOCUS = { read: TID_ASSISTANT_INPUT, edit: TID_SIDE_PANE_FULL_VIEW_TOGGLE };
const LEFT_FOCUS = { read: TID_COMPANY_SITE_READ, edit: TID_COMPANY_SITE_OPEN_WORKBENCH };

/**
 * 进出时点过的按钮会消失。用键盘操作时焦点交给换上来的那个，不掉到页面开头；
 * 用鼠标点的不动焦点，否则会弹出按钮的提示，盖住下面的内容。要在切换之前调用。
 */
function focusReplacement(testId: string): void {
  if (!document.activeElement?.matches(":focus-visible")) return;
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
      .find((button) => button.offsetParent !== null)
      ?.focus();
  });
}

/** 工作台的完整视图记在自己名下，进出都不改当前对话的那一份。 */
const WORKBENCH_OWNER_ID = "__library__";

export function useDocumentWorkbenchView({
  isDesktop,
  isWebRemoteControl,
  workspacePath,
  workspaceIdentity,
  mainView,
  onMainViewChange,
  isSidePaneOpen,
  onOpenSidePane,
  sidePaneState,
  isSidebarVisible,
  onToggleSidebar,
}: {
  isDesktop: boolean;
  isWebRemoteControl: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  mainView: WorkspaceMainView;
  onMainViewChange: (view: WorkspaceMainView) => void;
  isSidePaneOpen: boolean;
  onOpenSidePane: () => void;
  sidePaneState: WorkspaceSidePaneState | null;
  isSidebarVisible: boolean;
  onToggleSidebar: () => void;
}): {
  view: DocumentWorkbenchView;
  /** 从侧栏或别处打开资料库。指明了要看哪里，或已经在工作台里时，看的是资料库页面。 */
  onOpenLibrary: (hasTarget: boolean) => void;
  isSidebarVisible: boolean;
  onToggleSidebar: () => void;
} {
  const services = useOptionalBaseWorkspaceServices();
  const isAvailable = !isWebRemoteControl && Boolean(services?.documentAssistantService);
  const canEnlarge = isAvailable && isDesktop;
  const hasPage = pickCompanySiteTabId(sidePaneState) !== null;
  const controller = useSidePaneFullView({
    workspacePath,
    workspaceIdentity,
    ownerId: WORKBENCH_OWNER_ID,
    isSidePaneOpen: isSidePaneOpen && hasPage,
    enabled: canEnlarge,
  });
  const isActive = mainView === "library" && controller.fullView !== null;

  const returnToRef = useRef<WorkspaceMainView>("library");
  const entryRef = useRef<CompanySiteWorkbenchEntry>("edit");
  // 进工作台时收起侧栏，但不动用户原来的开关：工作台里另记一个，退出后自然恢复。
  const [isWorkbenchSidebarVisible, setWorkbenchSidebarVisible] = useState(false);
  const latest = useRef({ mainView, isActive });
  latest.current = { mainView, isActive };

  const { enter, exit } = controller;
  const open = useCallback(
    (entry: CompanySiteWorkbenchEntry) => {
      if (!canEnlarge || latest.current.isActive) return;
      focusReplacement(ENTERED_FOCUS[entry]);
      entryRef.current = entry;
      returnToRef.current = latest.current.mainView;
      setWorkbenchSidebarVisible(false);
      onOpenSidePane();
      enter(ENTER_STATES[entry]);
      onMainViewChange("library");
    },
    [canEnlarge, enter, onMainViewChange, onOpenSidePane],
  );
  const close = useCallback(() => {
    focusReplacement(LEFT_FOCUS[entryRef.current]);
    exit();
    onMainViewChange(returnToRef.current);
  }, [exit, onMainViewChange]);
  const onOpenLibrary = useCallback(
    (hasTarget: boolean) => {
      returnToRef.current = "library";
      if (hasTarget || latest.current.isActive) exit();
    },
    [exit],
  );

  // 收起面板、关掉最后一个网页也是退出，同样回到进来之前的页面；在绘制前切换，不闪一下资料库。
  const wasActiveRef = useRef(isActive);
  useLayoutEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (wasActive && !isActive && mainView === "library") onMainViewChange(returnToRef.current);
  }, [isActive, mainView, onMainViewChange]);

  const toggleSidebar = useCallback(() => {
    if (latest.current.isActive) setWorkbenchSidebarVisible((visible) => !visible);
    else onToggleSidebar();
  }, [onToggleSidebar]);

  const view = useMemo(
    () => ({ isAvailable, canEnlarge, isActive, controller, open, close }),
    [canEnlarge, close, controller, isActive, isAvailable, open],
  );
  return {
    view,
    onOpenLibrary,
    isSidebarVisible: isActive ? isWorkbenchSidebarVisible : isSidebarVisible,
    onToggleSidebar: toggleSidebar,
  };
}
