import { useCallback } from "react";
import { connectorErrorCode, inboxErrorCode, type InboxIssue } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { connectorIssueText } from "@/connectors/index.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { isServiceChannelUnavailable } from "@/panel-kit/index.js";

/** 旧版电脑没有收件箱频道，这类连接直接当作没有收件箱，不提示重试。 */
export function isInboxUnavailable(error: unknown): boolean {
  return isServiceChannelUnavailable(error, "inbox");
}

/** 认得出错误码的失败。服务明确拒绝了，和“断线，不知道有没有执行”是两回事。 */
export function knownInboxIssue(error: unknown): InboxIssue | null {
  const code = inboxErrorCode(error);
  if (code) return { code };
  const connector = connectorErrorCode(error);
  return connector ? { code: "connector", connector: { code: connector } } : null;
}

/** 换成错误码并记日志。只记动作和错误码：未知错误的 message 可能带消息内容。 */
export function reportInboxFailure(action: string, error: unknown): InboxIssue {
  const issue = knownInboxIssue(error) ?? { code: "internal" };
  logger.warn("[inbox] 操作失败", {
    action,
    code: issue.connector?.code ?? issue.code,
    error: error instanceof Error ? error.name : typeof error,
  });
  return issue;
}

export function inboxIssueText(intl: IntlInstance, issue: InboxIssue): string {
  if (issue.connector) return connectorIssueText(intl, issue.connector);
  const id = `inbox.issue.${issue.code}`;
  const text = intl.formatMessage({ id });
  // 没有的文案会原样返回 id；服务比界面新时可能出现没见过的错误码。
  return text === id ? intl.formatMessage({ id: "inbox.issue.internal" }) : text;
}

export function useInboxErrorToast(): (action: string, error: unknown) => void {
  const { intl } = useMcodeIntl();
  return useCallback(
    (action, error) => {
      toast(inboxIssueText(intl, reportInboxFailure(action, error)), { variant: "warning" });
    },
    [intl],
  );
}
