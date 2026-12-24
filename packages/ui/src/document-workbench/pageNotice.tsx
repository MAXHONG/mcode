import type { ReactNode } from "react";
import { ASSISTANT_LIMITS, type AssistantPage, type ConnectorIssueCode } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  openConnectionsSettings,
  useConnectorAccountName,
  useConnectorsSummary,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { PageDocument } from "./assistantPages.js";
import { BlockedByAdmin } from "./BlockedByAdmin.js";
import { IssueNote } from "./IssueNote.js";
import { useWorkbenchText } from "./workbenchText.js";

type Unavailable = Extract<AssistantPage, { state: "unavailable" }>;
type NextStep = "sign-in" | "sign-in-again" | "connections" | "retry";

/** 没有列出来的（断网、限流、平台出错）过一会儿可能就好。 */
const STEP_OF_ISSUE: Partial<Record<ConnectorIssueCode, NextStep | null>> = {
  "signed-out": "sign-in-again",
  "credential-unavailable": "sign-in-again",
  "permission-missing": "connections",
  "app-unavailable": "connections",
  "platform-changed": null,
};

/** 别人刚给了权限、放开了限制，或文档刚移回来，就能读了。 */
const CAN_CHANGE: ReadonlySet<Unavailable["reason"]> = new Set([
  "no-access",
  "blocked-by-admin",
  "restricted",
  "unrecognized",
]);

/** 点一下就能往下走的给按钮；要用户去网页上做的，做法写在说明里。 */
function nextStepOf({ reason, issue }: Unavailable): NextStep | null {
  if (reason === "not-connected") return "sign-in";
  if (CAN_CHANGE.has(reason)) return "retry";
  if (reason !== "failed") return null;
  const step = issue ? STEP_OF_ISSUE[issue.code] : undefined;
  return step === undefined ? "retry" : step;
}

export interface PageNotice {
  tone: "neutral" | "loading" | "warning";
  message: ReactNode;
  action: ReactNode;
}

/** 网页里没有能问的文档时，写明原因和下一步。开场和输入框上面用同一份，不会说得不一样。 */
export function usePageNotice({
  page: { status, page, refresh, choosing, chooseAccount },
  opening,
  onSignIn,
}: {
  page: PageDocument;
  /** 旁边开着网页，但还没有打开好，或停在登录页。 */
  opening: boolean;
  onSignIn(request: ConnectorSignInRequest): void;
}): PageNotice | null {
  const { intl } = useMcodeIntl();
  const { text, count } = useWorkbenchText();
  const { nameOf } = useConnectorsSummary();
  const accountName = useConnectorAccountName();
  const button = (label: string, run: () => void) => (
    <Button type="button" variant="outline" onClick={run}>
      {label}
    </Button>
  );
  const retry = () => button(intl.formatMessage({ id: "common.retry" }), () => void refresh());
  if (status === "none")
    return {
      tone: "neutral",
      message: text(opening ? "page.opening" : "page.none"),
      action: null,
    };
  if (status === "loading")
    return { tone: "loading", message: text("page.recognizing"), action: null };
  if (status === "failed" || page === null)
    return { tone: "warning", message: text("page.failed"), action: retry() };
  if (page.state === "ready") return null;
  if (page.state === "choose-account")
    return {
      tone: "neutral",
      message: text("page.choose"),
      action: (
        <div
          className="flex min-w-0 flex-wrap gap-1.5"
          role="group"
          aria-label={text("page.choose")}
        >
          {page.accountIds.map((accountId) => (
            <Button
              key={accountId}
              type="button"
              variant="outline"
              className="max-w-full"
              disabled={choosing}
              onClick={() => void chooseAccount(accountId)}
            >
              <span className="truncate">
                {accountName(accountId)?.full ?? text("page.unknownAccount")}
              </span>
            </Button>
          ))}
        </div>
      ),
    };
  const { reason, connector, issue } = page;
  const signIn = (label: string) =>
    connector
      ? button(label, () => onSignIn({ connectorId: connector, accountId: null, grants: null }))
      : null;
  const actions: Record<NextStep, () => ReactNode> = {
    "sign-in": () => signIn(text("signIn.action")),
    "sign-in-again": () => signIn(text("signIn.again")),
    connections: () => button(text("page.openConnections"), openConnectionsSettings),
    retry,
  };
  const step = nextStepOf(page);
  return {
    tone: reason === "not-a-document" ? "neutral" : "warning",
    message:
      reason === "blocked-by-admin" ? (
        <BlockedByAdmin connector={connector} />
      ) : reason === "failed" && issue ? (
        <IssueNote issue={issue} connector={connector} />
      ) : (
        text(`page.reason.${reason}`, {
          product: connector ? nameOf(connector) : "",
          limit: count(ASSISTANT_LIMITS.textChars),
        })
      ),
    action: step ? actions[step]() : null,
  };
}
