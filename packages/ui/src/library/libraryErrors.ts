import { useCallback } from "react";
import { libraryErrorCode, type LibraryIssueCode } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { isServiceChannelUnavailable } from "@/panel-kit/index.js";

/** 手机远控没有开放资料库频道，这类连接直接当作没有资料库，不提示重试。 */
export function isLibraryChannelUnavailable(error: unknown): boolean {
  return isServiceChannelUnavailable(error, "library");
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

/** 在线文档不能“拆开再导入”，这几种情况的下一步和本机文件不同。 */
const ONLINE_TEXT: ReadonlySet<LibraryIssueCode> = new Set([
  "file-too-large",
  "file-empty",
  "file-corrupt",
  "needs-ocr",
  "parse-timeout",
  "content-truncated",
  "parts-unread",
]);

/** 错误码换成“原因 + 下一步”。服务比界面新时可能出现没见过的错误码，按通用错误显示。 */
export function libraryIssueText(
  intl: IntlInstance,
  code: LibraryIssueCode,
  online = false,
): string {
  const id = `library.issue.${online && ONLINE_TEXT.has(code) ? "online." : ""}${code}`;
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
