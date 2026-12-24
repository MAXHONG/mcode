import { ChevronRightIcon } from "lucide-react";
import type { ConnectorDescriptor, ConnectorIssueCode } from "@mcode/shared";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { grantStateOf, type LoginOutcome } from "./connectorGrants.js";
import { useGrantNames } from "./connectorText.js";
import { IssueText } from "./IssueText.js";

/** 通用的说法针对整次登录，例如“原来的连接没有改动”；而这次已经成功，只有个别授权没保存。 */
const PARTIAL_ISSUES: Partial<Record<ConnectorIssueCode, string>> = {
  "account-mismatch": "login.grantMismatch",
  "login-expired": "login.grantExpired",
};

/**
 * 登录成功后要说的话：没有增加账号、消息去哪里看、少了哪些授权和原因、不能确认是谁、平台给的说明。都没有时不显示。
 */
export function LoginOutcomeText({
  connector,
  outcome,
}: {
  connector: ConnectorDescriptor;
  outcome: LoginOutcome;
}) {
  const { intl } = useMcodeIntl();
  const { overview } = useConnections();
  const grantNames = useGrantNames(connector);
  const text = (id: string, grants?: readonly string[]) =>
    intl.formatMessage(
      { id: `connections.${id}` },
      grants ? { grants: grantNames(grants) } : undefined,
    );
  const account = overview.accounts.find(({ id }) => id === outcome.accountId) ?? null;
  const isReviewing = (id: string) => grantStateOf(account, id) === "pending-review";
  const reviewing = outcome.missingGrants.filter(isReviewing);
  const missing = outcome.missingGrants.filter((id) => !isReviewing(id));
  const partialIssue = outcome.issue ? PARTIAL_ISSUES[outcome.issue.code] : undefined;
  return (
    <>
      {outcome.alreadyConnected ? <p className="mt-1">{text("login.alreadyConnected")}</p> : null}
      {outcome.openInbox ? <p className="mt-1">{text("login.messagesReady")}</p> : null}
      {reviewing.length > 0 ? <p className="mt-1">{text("grant.reviewing", reviewing)}</p> : null}
      {missing.length > 0 ? <p className="mt-1">{text("login.missingGrants", missing)}</p> : null}
      {outcome.issue ? (
        <div className="mt-1">
          {partialIssue ? text(partialIssue) : <IssueText issue={outcome.issue} />}
        </div>
      ) : null}
      {outcome.unverified ? <p className="mt-1">{text("login.unverified")}</p> : null}
      {outcome.note && reviewing.length > 0 ? (
        // 等审核时平台的说明是一串权限代码，用户看不懂，要找管理员时才用得上。
        <Collapsible className="mt-1">
          <CollapsibleTrigger className="group/note inline-flex items-center gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused/30">
            <ChevronRightIcon
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]/note:rotate-90"
              aria-hidden="true"
            />
            {text("login.platformNote")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mt-1 break-words whitespace-pre-line select-text">{outcome.note}</p>
          </CollapsibleContent>
        </Collapsible>
      ) : outcome.note ? (
        <p className="mt-1 whitespace-pre-line">{outcome.note}</p>
      ) : null}
    </>
  );
}
