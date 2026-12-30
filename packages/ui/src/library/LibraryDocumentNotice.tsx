import { useState } from "react";
import type { LibraryDocument } from "@mcode/shared";
import {
  TID_LIBRARY_DETAIL,
  TID_LIBRARY_DETAIL_ORGANIZE,
  TID_LIBRARY_DETAIL_STATE,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  ConnectorSignIn,
  spaceLatin,
  useConnectorsSummary,
  useGrantRequest,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { LibraryConnectionButton } from "./LibraryConnectionButton.js";
import { libraryIssueText } from "./libraryErrors.js";
import {
  canOrganizeLibraryDocument,
  formatLibraryDay,
  libraryDocumentState,
} from "./libraryFormat.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

interface LibraryDocumentNoticeProps {
  document: LibraryDocument;
  paused: boolean;
  onOpenModels: () => void;
  onReread: () => void;
}

/** 文档没有整理好、内容不全、读不到或原文有变化时，说明影响和能做什么。 */
export function LibraryDocumentNotice(props: LibraryDocumentNoticeProps) {
  const [signIn, setSignIn] = useState<ConnectorSignInRequest | null>(null);
  return (
    <>
      <DocumentNotice {...props} onAuthorize={setSignIn} />
      {/* 授权后这篇会自动重新读，说明跟着就没了；登录窗口里可能还有要看的话。 */}
      <ConnectorSignIn request={signIn} onSucceeded={NOTHING_TO_DO} />
    </>
  );
}

const NOTHING_TO_DO = () => {};

function DocumentNotice({
  document,
  paused,
  onOpenModels,
  onReread,
  onAuthorize,
}: LibraryDocumentNoticeProps & { onAuthorize: (request: ConnectorSignInRequest) => void }) {
  const { intl, locale } = useMcodeIntl();
  const { available: canConnect, isUninstalled } = useConnectorsSummary();
  const productName = useLibraryProductName();
  const grantRequest = useGrantRequest();
  const state = libraryDocumentState(document);
  if (!state) return null;
  const { issue, remote, status, sourceState } = document;
  const pending = status === "queued" || status === "reading";
  const pausedHere = status === "queued" && paused;
  const detached = state.messageId === "library.status.detached";
  const uninstalled = remote !== null && isUninstalled(remote.connector);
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

  const stopped = reason === "source-signed-out" || reason === "source-disabled";

  const hintId = () => {
    if (lacking) return "library.notice.lacking";
    if (pausedHere) return "library.notice.paused";
    if (sourceState === "missing" && remote) return "library.status.missing.onlineHint";
    if (state.messageId === "library.status.changed" && remote)
      return "library.status.changed.onlineHint";
    if (detached) {
      const hint = document.pointCount === 0 ? "emptyHint" : "hint";
      return `library.status.detached.${uninstalled ? "uninstalled." : ""}${hint}`;
    }
    return `${state.messageId}.hint`;
  };
  const rereadId = noAccess
    ? "library.detail.retry"
    : listed
      ? "library.detail.organize"
      : "library.detail.reread";
  const needsModel = issue?.code.startsWith("model-") || pausedHere;
  // 只差一项授权、账号还登录着：直接补这一项，不用去设置里找。旧记录没有写是哪一项。
  const lacking =
    remote && noAccess && issue?.code === "source-not-authorized"
      ? grantRequest(remote.connector, remote.accountId, issue.detail)
      : null;
  const needsConnection =
    canConnect &&
    !lacking &&
    (detached || stopped || state.messageId === "library.status.notAuthorized");
  // 补上授权会自动重新读，没补之前再试也没有用。
  const canReread =
    !lacking &&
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
          {lacking ? (
            <Button
              type="button"
              variant="outline"
              data-testid={testId(TID_LIBRARY_DETAIL, "authorize")}
              onClick={() => onAuthorize(lacking.request)}
            >
              {intl.formatMessage({ id: "library.notice.authorize" }, { grant: lacking.name })}
            </Button>
          ) : null}
          {needsConnection ? <LibraryConnectionButton uninstalled={uninstalled} /> : null}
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
        {stopped && uninstalled
          ? intl.formatMessage({ id: "library.original.uninstalled" })
          : reason
            ? libraryIssueText(intl, reason, remote !== null)
            : spaceLatin(
                intl.formatMessage(
                  { id: hintId() },
                  {
                    product: remote ? productName(remote.connector) : "",
                    grant: lacking?.name ?? "",
                    date: formatLibraryDay(document.sourceModifiedAt, locale),
                  },
                ),
              )}
      </p>
    </PanelNotice>
  );
}
