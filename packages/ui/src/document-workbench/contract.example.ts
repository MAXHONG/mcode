import type { AssistantReminder, DocumentAssistantPaneProps } from "./contract.js";

/** 示例：外框把网页标签页的状态换成会话要的参数；登录页的地址不交给会话。 */
export function paneProps(
  page: { url: string; login: boolean; reload(): void } | null,
  onOpenDocument: (url: string) => void,
): DocumentAssistantPaneProps {
  return {
    pageUrl: page && !page.login ? page.url : null,
    onOpenDocument,
    onReloadPage: page ? () => page.reload() : null,
  };
}

/** 示例：通知只写数量，不写文档标题。 */
export function reminderKey({ kind, count }: AssistantReminder): string {
  return `${kind}:${count}`;
}
