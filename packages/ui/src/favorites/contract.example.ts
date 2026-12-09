/**
 * favorites-ui 标准调用示例：在消息底部渲染收藏与导出操作按钮。
 */
import type { MessageFavoriteAndExportActionsProps } from "./contract.js";

export function exampleMessageFavoriteAndExportProps(): MessageFavoriteAndExportActionsProps {
  return {
    rowId: "msg-1",
    text: "# 架构方案\n\n使用常驻守护进程降低延迟。",
    source: {
      projectName: "mcode",
      sessionTitle: "架构评审",
    },
  };
}
