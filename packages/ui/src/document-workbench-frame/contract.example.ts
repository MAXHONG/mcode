import type { DocumentWorkbenchView, WorkbenchAssistantProps } from "./contract.js";

/** 示例：快捷键在资料库和收件箱里切换工作台；没有打开公司网址时没有可放大的。 */
export function toggleWorkbench(view: DocumentWorkbenchView, hasPage: boolean): void {
  if (view.isActive) view.close();
  else if (hasPage) view.open("edit");
}

/** 示例：会话单独占一个标签时没有停靠和浮动的按钮。 */
export function assistantPlacement(
  view: DocumentWorkbenchView,
  placement: WorkbenchAssistantProps["placement"],
): WorkbenchAssistantProps["placement"] {
  return view.controller.fullView?.surface === "conversation" ? null : placement;
}
