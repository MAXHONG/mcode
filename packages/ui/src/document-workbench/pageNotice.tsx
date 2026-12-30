import type { ReactNode } from "react";
import { ASSISTANT_LIMITS, type AssistantPage, type ConnectorIssueCode } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  openConnectionsSettings,
  useConnectorAccountName,
  useConnectorsSummary,
  useSourceTrouble,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { requestPluginStoreOpen } from "@/lib/pluginStoreNavigation.js";
import type { PageDocument } from "./assistantPages.js";
import { BlockedByAdmin } from "./BlockedByAdmin.js";
import { IssueNote } from "./IssueNote.js";
import type { WorkbenchMention } from "./workbenchMemory.js";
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
  /** 只能参考的这一篇已经点名或在任务里了：输入框上面有它的名字，那里不再说一遍。 */
  referenced?: boolean;
}

/** 网页里没有能问的文档，或者能问、网页却还停在登录页时，写明原因和下一步。开场和输入框上面用同一份，不会说得不一样。 */
export function usePageNotice({
  page: { status, page, refresh, choosing, chooseAccount },
  signingIn,
  referenced,
  onSignIn,
  onReference,
}: {
  page: PageDocument;
  /** 旁边的网页停在登录页。 */
  signingIn: boolean;
  /** 已经点名，或者任务里已经在用的文档。 */
  referenced: readonly { libraryId: string | null }[];
  onSignIn(request: ConnectorSignInRequest): void;
  onReference(document: WorkbenchMention): void;
}): PageNotice | null {
  const { intl } = useMcodeIntl();
  const { text, count } = useWorkbenchText();
  const { nameOf } = useConnectorsSummary();
  const accountName = useConnectorAccountName();
  const troubleOf = useSourceTrouble();
  const button = (label: string, run: () => void) => (
    <Button type="button" variant="outline" onClick={run}>
      {label}
    </Button>
  );
  const retry = () => button(intl.formatMessage({ id: "common.retry" }), () => void refresh());
  if (status === "none") return { tone: "neutral", message: text("page.none"), action: null };
  if (status === "loading")
    return { tone: "loading", message: text("page.recognizing"), action: null };
  if (status === "failed" || page === null)
    return { tone: "warning", message: text("page.failed"), action: retry() };
  // 网页和 AI 各用各的登录：不说清楚，看着登录页会以为要先登录才能问。
  if (page.state === "ready")
    return signingIn ? { tone: "neutral", message: text("page.signingIn"), action: null } : null;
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
  const { reason, connector, issue, needs, reference } = page;
  // 插件带来的文档，在资料库里：改不了，但能参考，不是读不了。
  if (reference) {
    const { libraryId, title } = reference;
    // 读不到原文时点名没有用，先请用户去处理；已经点名过的也要说。
    const trouble = troubleOf(reference.connector, reference.accountId);
    if (trouble)
      return {
        tone: "warning",
        message: text(`page.reference.${trouble}`),
        action:
          trouble === "uninstalled"
            ? button(intl.formatMessage({ id: "connections.plugins.action.store" }), () =>
                requestPluginStoreOpen(),
              )
            : button(text("page.openConnections"), openConnectionsSettings),
      };
    const isReferenced = referenced.some((document) => document.libraryId === libraryId);
    return {
      tone: "neutral",
      message: text("page.reference"),
      action: isReferenced
        ? null
        : button(text("rail.mention"), () => onReference({ libraryId, title })),
      referenced: isReferenced,
    };
  }
  const signIn = (label: string) =>
    connector
      ? button(label, () => onSignIn({ connectorId: connector, accountId: null, grants: null }))
      : null;
  const actions: Record<NextStep, () => ReactNode> = {
    "sign-in": () => signIn(text("signIn.action")),
    "sign-in-again": () => signIn(text("signIn.again")),
    // 知道缺哪几项时就在这里补，不用去设置里找。
    connections: () =>
      connector && needs
        ? button(text("grant.accept"), () => onSignIn({ connectorId: connector, ...needs }))
        : button(text("page.openConnections"), openConnectionsSettings),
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
