import { useCallback } from "react";
import { connectorErrorCode, type ConnectorIssue, type ConnectorIssueCode } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { isServiceChannelUnavailable } from "@/panel-kit/index.js";

/** 手机远控没有开放连接管理，不提示重试。 */
export function isConnectorsUnavailable(error: unknown): boolean {
  return isServiceChannelUnavailable(error, "connectors");
}

/** 取错误码并记日志。只记动作和错误码：未知错误的 message 可能带平台返回的内容。 */
export function reportConnectorFailure(action: string, error: unknown): ConnectorIssueCode {
  const code = connectorErrorCode(error) ?? "internal";
  logger.warn("[connectors] 操作失败", {
    action,
    code,
    error: error instanceof Error ? error.name : typeof error,
  });
  return code;
}

type KnownIssue = Pick<ConnectorIssue, "code" | "detail">;

/** detail 有专门的说法时返回它。其他的 detail（例如权限名）没有，由 IssueText 原样列出。 */
export function connectorDetailText(intl: IntlInstance, issue: KnownIssue): string | null {
  if (!issue.detail) return null;
  const id = `connections.issue.${issue.code}.${issue.detail}`;
  const text = intl.formatMessage({ id });
  return text === id ? null : text;
}

/**
 * 错误换成“原因 + 下一步”。能给出整个 issue 时不要只给错误码，有的原因写在 detail 里。
 * 服务比界面新时可能出现没见过的错误码，按通用错误显示。
 */
export function connectorIssueText(
  intl: IntlInstance,
  issue: ConnectorIssueCode | KnownIssue,
): string {
  const known = typeof issue === "string" ? { code: issue } : issue;
  const id = `connections.issue.${known.code}`;
  const text = connectorDetailText(intl, known) ?? intl.formatMessage({ id });
  return text === id ? intl.formatMessage({ id: "connections.issue.internal" }) : text;
}

export function useConnectorErrorToast(): (action: string, error: unknown) => void {
  const { intl } = useMcodeIntl();
  return useCallback(
    (action, error) => {
      toast(connectorIssueText(intl, reportConnectorFailure(action, error)), {
        variant: "warning",
      });
    },
    [intl],
  );
}
