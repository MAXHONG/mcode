import type { WorkspaceSidePaneState, WorkspaceSidePaneTab } from "@/lib/workspaceSidePane.js";

export const CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT = "mcode:close-active-context-request";

export function getCloseActiveContextSidePaneTab(options: {
  isWorkspaceVisible: boolean;
  isSidePaneCollapsed: boolean;
  sidePaneState: WorkspaceSidePaneState | null;
  /** 面板里正显示的标签；资料库和收件箱里只看得到公司网址，不能关掉藏在后面的对话标签。 */
  displayedTabId: string | null;
}): WorkspaceSidePaneTab | null {
  if (!options.isWorkspaceVisible || options.isSidePaneCollapsed) {
    return null;
  }

  return options.sidePaneState?.tabs.find((tab) => tab.id === options.displayedTabId) ?? null;
}
