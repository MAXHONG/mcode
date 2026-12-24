import { useCallback } from "react";
import {
  connectorErrorCode,
  libraryErrorCode,
  type ConnectorIssueCode,
  type LibraryIssueCode,
} from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { connectorIssueText } from "@/connectors/index.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { libraryIssueText } from "@/library/index.js";
import { logger } from "@/logger.js";
import { isServiceChannelUnavailable } from "@/panel-kit/index.js";

/**
 * 服务明确拒绝的有错误码。disconnected 是没有得到回答：不知道有没有执行，要用同一个编号再试，
 * 不能当成没有执行。
 */
export type WorkbenchFailure =
  | { kind: "connector"; code: ConnectorIssueCode }
  | { kind: "model"; code: LibraryIssueCode }
  | { kind: "disconnected" }
  /** 旧版服务端没有这个功能，再试也没有用。 */
  | { kind: "unavailable" };

export function workbenchFailureOf(error: unknown): WorkbenchFailure {
  const connector = connectorErrorCode(error);
  if (connector) return { kind: "connector", code: connector };
  if (isServiceChannelUnavailable(error, "document-assistant")) return { kind: "unavailable" };
  const library = libraryErrorCode(error);
  return library ? { kind: "model", code: library } : { kind: "disconnected" };
}

/** 只记动作和错误码：未知错误的 message 可能带文档内容。 */
export function reportWorkbenchFailure(action: string, error: unknown): WorkbenchFailure {
  const failure = workbenchFailureOf(error);
  logger.warn("[document-workbench] 操作失败", {
    action,
    code: "code" in failure ? failure.code : failure.kind,
    error: error instanceof Error ? error.name : typeof error,
  });
  return failure;
}

export function workbenchFailureText(intl: IntlInstance, failure: WorkbenchFailure): string {
  if (!("code" in failure))
    return intl.formatMessage({ id: `documentAssistant.failure.${failure.kind}` });
  if (failure.kind === "model") return libraryIssueText(intl, failure.code);
  // 这几种在工作台里有更具体的意思。
  if (failure.code === "conflict" || failure.code === "busy")
    return intl.formatMessage({ id: `documentAssistant.failure.${failure.code}` });
  return connectorIssueText(intl, failure.code);
}

export function useWorkbenchErrorToast(): (action: string, error: unknown) => void {
  const { intl } = useMcodeIntl();
  return useCallback(
    (action, error) => {
      const failure = reportWorkbenchFailure(action, error);
      // 别的窗口已经点过，不是出错。
      const settled = failure.kind === "connector" && failure.code === "conflict";
      toast(workbenchFailureText(intl, failure), { variant: settled ? "info" : "warning" });
    },
    [intl],
  );
}
