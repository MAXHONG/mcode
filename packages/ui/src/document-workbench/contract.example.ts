import type { AssistantReminder, DocumentAssistantPaneProps } from "./contract.js";

/** 示例：外框把网页标签页的状态换成会话要的参数；停在登录页时给要看的那一篇，不给登录页自己的地址。 */
export function paneProps(
  page: { wantedUrl: string; signingIn: boolean; reload(): void } | null,
  onOpenDocument: (url: string) => void,
): DocumentAssistantPaneProps {
  return {
    pageUrl: page?.wantedUrl ?? null,
    pageSigningIn: page?.signingIn ?? false,
    onOpenDocument,
    onReloadPage: page ? () => page.reload() : null,
  };
}

/** 示例：通知只写数量，不写文档标题。 */
export function reminderKey({ kind, count }: AssistantReminder): string {
  return `${kind}:${count}`;
}
