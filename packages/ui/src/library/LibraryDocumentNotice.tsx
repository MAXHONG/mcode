import type { LibraryDocument } from "@mcode/shared";
import {
  TID_LIBRARY_DETAIL_CONNECTIONS,
  TID_LIBRARY_DETAIL_ORGANIZE,
  TID_LIBRARY_DETAIL_STATE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { openConnectionsSettings, useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { libraryIssueText } from "./libraryErrors.js";
import {
  canOrganizeLibraryDocument,
  formatLibraryDay,
  libraryDocumentState,
} from "./libraryFormat.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

/** 文档没有整理好、内容不全、读不到或原文有变化时，说明影响和能做什么。 */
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
  const { intl, locale } = useMcodeIntl();
  const { available: canConnect } = useConnectorsSummary();
  const productName = useLibraryProductName();
  const state = libraryDocumentState(document);
  if (!state) return null;
  const { issue, remote, status, sourceState } = document;
  const pending = status === "queued" || status === "reading";
  const pausedHere = status === "queued" && paused;
  const detached = state.messageId === "library.status.detached";
  const listed = state.messageId === "library.status.listed";
  const noAccess = sourceState === "no-access" && !pending;
  // 读不到原文时，之前整理留下的原因已经不重要了。
  const reason =
    issue &&
    sourceState !== "missing" &&
    !noAccess &&
    (status === "failed" ||
      status === "partial" ||
      (!pausedHere && issue.code.startsWith("source-")))
      ? issue.code
      : null;

  const hintId = () => {
    if (pausedHere) return "library.notice.paused";
    if (sourceState === "missing" && remote) return "library.status.missing.onlineHint";
    if (state.messageId === "library.status.changed" && remote)
      return "library.status.changed.onlineHint";
    if (detached && document.pointCount === 0) return "library.status.detached.emptyHint";
    return `${state.messageId}.hint`;
  };
  const rereadId = noAccess
    ? "library.detail.retry"
    : listed
      ? "library.detail.organize"
      : "library.detail.reread";
  const needsModel = issue?.code.startsWith("model-") || pausedHere;
  const needsConnection =
    canConnect &&
    (detached ||
      reason === "source-signed-out" ||
      state.messageId === "library.status.notAuthorized");
  const canReread =
    canOrganizeLibraryDocument(document) &&
    !pending &&
    (status !== "ready" || sourceState !== "current");

  return (
    <PanelNotice
      tone={state.tone}
      role="status"
      data-testid={TID_LIBRARY_DETAIL_STATE}
      action={
        <>
          {needsModel ? (
            <Button type="button" variant="outline" onClick={onOpenModels}>
              {intl.formatMessage({ id: "library.page.models" })}
            </Button>
          ) : null}
          {needsConnection ? (
            <Button
              type="button"
              variant="outline"
              data-testid={TID_LIBRARY_DETAIL_CONNECTIONS}
              onClick={openConnectionsSettings}
            >
              {intl.formatMessage({ id: "library.connections.open" })}
            </Button>
          ) : null}
          {canReread ? (
            <Button
              type="button"
              variant="outline"
              data-testid={listed ? TID_LIBRARY_DETAIL_ORGANIZE : undefined}
              onClick={onReread}
            >
              {intl.formatMessage({ id: rereadId })}
            </Button>
          ) : null}
        </>
      }
    >
      <p className="font-medium">{intl.formatMessage({ id: state.messageId })}</p>
      <p>
        {reason
          ? libraryIssueText(intl, reason, remote !== null)
          : intl.formatMessage(
              { id: hintId() },
              {
                product: remote ? productName(remote.connector) : "",
                date: formatLibraryDay(document.sourceModifiedAt, locale),
              },
            )}
      </p>
    </PanelNotice>
  );
}
