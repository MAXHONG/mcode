import type { LibraryDocument } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { libraryIssueText } from "./libraryErrors.js";
import { libraryDocumentState } from "./libraryFormat.js";
import { LibraryNotice } from "./LibraryParts.js";

/** 文档没有整理好、内容不全或原文有变化时，说明影响和能做什么。 */
export function LibraryDocumentNotice({
  document,
  paused,
  onOpenModels,
  onReread,
}: {
  document: LibraryDocument;
  paused: boolean;
  onOpenModels: () => void;
  onReread: () => void;
}) {
  const { intl } = useMcodeIntl();
  const state = libraryDocumentState(document);
  if (!state) return null;
  const { issue, status, sourceState } = document;
  // 有具体原因时写原因；排队、整理中、原文变化没有错误码，用状态自己的说明。
  const detail =
    issue && sourceState !== "missing" && (status === "failed" || status === "partial")
      ? libraryIssueText(intl, issue.code)
      : intl.formatMessage({
          id: status === "queued" && paused ? "library.notice.paused" : `${state.messageId}.hint`,
        });
  const needsModel = issue?.code.startsWith("model-") || (status === "queued" && paused);
  const canReread = status === "failed" || status === "partial" || sourceState !== "current";

  return (
    <LibraryNotice
      tone={state.tone}
      role="status"
      action={
        <>
          {needsModel ? (
            <Button type="button" variant="outline" onClick={onOpenModels}>
              {intl.formatMessage({ id: "library.page.models" })}
            </Button>
          ) : null}
          {canReread && status !== "queued" && status !== "reading" ? (
            <Button type="button" variant="outline" onClick={onReread}>
              {intl.formatMessage({ id: "library.detail.reread" })}
            </Button>
          ) : null}
        </>
      }
    >
      <p className="font-medium">{intl.formatMessage({ id: state.messageId })}</p>
      <p>{detail}</p>
    </LibraryNotice>
  );
}
