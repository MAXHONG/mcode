import { useCallback } from "react";
import { libraryErrorCode, type LibraryIssueCode } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/**
 * 手机远控没有开放资料库频道，RPC 会以 `name: "Unknown channel"` 失败
 * （packages/rpc/src/channelServer.ts）。这类连接直接当作没有资料库，不提示重试。
 */
export function isLibraryChannelUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === "Unknown channel" ||
    (typeof message === "string" && message.includes("Channel name 'library"))
  );
}

/** 取错误码并记日志。只记动作和错误码：未知错误的 message 可能带文件路径。 */
export function reportLibraryFailure(action: string, error: unknown): LibraryIssueCode {
  const code = libraryErrorCode(error) ?? "internal";
  logger.warn("[library] 操作失败", {
    action,
    code,
    error: error instanceof Error ? error.name : typeof error,
  });
  return code;
}

/** 错误码换成“原因 + 下一步”。服务比界面新时可能出现没见过的错误码，按通用错误显示。 */
export function libraryIssueText(intl: IntlInstance, code: LibraryIssueCode): string {
  const id = `library.issue.${code}`;
  const text = intl.formatMessage({ id });
  return text === id ? intl.formatMessage({ id: "library.issue.internal" }) : text;
}

export function useLibraryErrorToast(): (action: string, error: unknown) => void {
  const { intl } = useMcodeIntl();
  return useCallback(
    (action, error) => {
      toast(libraryIssueText(intl, reportLibraryFailure(action, error)), { variant: "warning" });
    },
    [intl],
  );
}
