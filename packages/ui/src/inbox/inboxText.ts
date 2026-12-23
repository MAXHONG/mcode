import { useCallback, useMemo } from "react";
import type {
  ConnectorText,
  InboxCategory,
  InboxConversationRef,
  InboxItemStatus,
  InboxMessage,
} from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

export type InboxText = (id: string, values?: Record<string, string | number>) => string;

/** 收件箱自己的文案，省去每处重复的前缀。 */
export function useInboxText(): InboxText {
  const { intl } = useMcodeIntl();
  return useCallback((id, values) => intl.formatMessage({ id: `inbox.${id}` }, values), [intl]);
}

/** 平台没有给名称的会话也要有个称呼，确认发送时尤其要看得出发到哪里。 */
export function useConversationTitle(): (
  conversation: Pick<InboxConversationRef, "title" | "kind">,
) => string {
  const text = useInboxText();
  return useCallback(
    ({ title, kind }) => title.trim() || text(`conversation.untitled.${kind}`),
    [text],
  );
}

/** 消息没有文字可以显示的原因，列表和对话里是同一句；用的时候要给 product。 */
export function noTextId(
  { kind, recalled }: Pick<InboxMessage, "kind" | "recalled">,
  mine = false,
): string {
  if (recalled) return mine ? "message.recalledByMe" : "message.recalled";
  if (kind === "encrypted") return "message.encrypted";
  return kind === "text" || kind === "system" ? "message.kind.other" : `message.kind.${kind}`;
}

/** 连接器自带的文字只有两种语言，其他界面语言显示英文，和界面文案的回退一致。 */
export function useConnectorText(): (text: ConnectorText) => string {
  const { locale } = useMcodeIntl();
  return useCallback((text) => text[locale === "zh-CN" ? "zh-CN" : "en-US"], [locale]);
}

export const CATEGORIES: readonly InboxCategory[] = ["reply", "action", "info", "other"];

/** 没有指定模型时只有规则分出的两组，叫“找我的”和“其他”。 */
export function useCategoryName(hasModel: boolean): (category: InboxCategory) => string {
  const text = useInboxText();
  return useMemo(() => {
    if (hasModel) return (category) => text(`category.${category}`);
    return (category) =>
      text(category === "reply" || category === "action" ? "category.mine" : "category.rest");
  }, [hasModel, text]);
}

/** 不是待处理的状态要写出来；待处理的返回 null。 */
export function statusTextId(status: InboxItemStatus): string | null {
  return status === "open" ? null : `status.${status}`;
}
