import { ChevronRightIcon } from "lucide-react";
import type { ConnectorDescriptor, ConnectorIssueCode, ConnectorSource } from "@mcode/shared";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useMcodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { grantStateOf, type LoginOutcome } from "./connectorGrants.js";
import { useConnectorText, useGrantNames } from "./connectorText.js";
import { IssueDiagnostics } from "./IssueDiagnostics.js";
import { IssueText } from "./IssueText.js";

/** 通用的说法针对整次登录，例如“原来的连接没有改动”；而这次已经成功，只有个别授权没保存。 */
const PARTIAL_ISSUES: Partial<Record<ConnectorIssueCode, string>> = {
  "account-mismatch": "login.grantMismatch",
  "login-expired": "login.grantExpired",
  "login-denied": "login.grantDenied",
};

/**
 * 登录成功后要说的话。第一句是有没有连上、正在同步什么；后面是没有增加账号、消息去哪里看、少了哪些授权和原因、
 * 不能确认是谁、平台给的说明，没有的不显示。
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
  const connectorText = useConnectorText();
  const text = (id: string, grants?: readonly string[]) =>
    intl.formatMessage(
      { id: `connections.${id}` },
      grants ? { grants: grantNames(grants) } : undefined,
    );
  const account = overview.accounts.find(({ id }) => id === outcome.accountId) ?? null;
  const isReviewing = (id: string) => grantStateOf(account, id) === "pending-review";
  const reviewing = outcome.missingGrants.filter(isReviewing);
  const missing = outcome.missingGrants.filter((id) => !isReviewing(id));
  // 少了哪一类内容要说清楚；其他几类的名字本身就看得懂。
  const missingDocuments = connector.grants.filter(
    ({ id, feature }) => feature === "documents" && missing.includes(id),
  );
  const missingOthers = missing.filter((id) => !missingDocuments.some((grant) => grant.id === id));
  const partialIssue = outcome.issue ? PARTIAL_ISSUES[outcome.issue.code] : undefined;
  // 没有授权所以没列出来的，下面写着缺哪一项，不再说一遍。
  const listingIssue =
    outcome.sources?.issue?.code === "permission-missing" && missingDocuments.length > 0
      ? null
      : (outcome.sources?.issue ?? null);
  const unselected = unselectedText(intl, outcome);
  return (
    <>
      <p>{headline(intl, outcome, account?.sources ?? [])}</p>
      {unselected ? <p className="mt-1">{unselected}</p> : null}
      {listingIssue ? (
        <div className="mt-1">
          <p>{text("login.sourcesIncomplete")}</p>
          <IssueText issue={listingIssue} />
        </div>
      ) : null}
      {outcome.alreadyConnected ? <p className="mt-1">{text("login.alreadyConnected")}</p> : null}
      {outcome.openInbox ? <p className="mt-1">{text("login.messagesReady")}</p> : null}
      {reviewing.length > 0 ? <p className="mt-1">{text("grant.reviewing", reviewing)}</p> : null}
      {missingDocuments.map((grant) => (
        <p key={grant.id} className="mt-1">
          {intl.formatMessage(
            { id: "connections.login.missingContent" },
            { grant: connectorText(grant.title), description: connectorText(grant.description) },
          )}
        </p>
      ))}
      {missingOthers.length > 0 ? (
        <p className="mt-1">{text("login.missingGrants", missingOthers)}</p>
      ) : null}
      {outcome.issue ? (
        <div className="mt-1">
          {partialIssue ? (
            text(partialIssue)
          ) : (
            <>
              <IssueText issue={outcome.issue} />
              <IssueDiagnostics connectorId={connector.id} issue={outcome.issue} />
            </>
          )}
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

function headline(
  intl: IntlInstance,
  { first, sources }: LoginOutcome,
  syncing: readonly ConnectorSource[],
): string {
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `connections.login.${id}` }, values);
  if (!sources) return text(first ? "connected" : "succeeded");
  const { added, left, issue } = sources;
  // 一个都没有加上、又没有出错的，都是另一个账号已经在同步的。
  if (added === 0)
    return left > 0 && !issue ? text("sourcesTaken", { count: left }) : text("sourcesNone");
  // 概况可能还没有刷新，查不到名字时只写数量。
  const [only] = syncing;
  return added === 1 && syncing.length === 1 && only
    ? text("syncingOne", { name: only.name })
    : text("syncing", { count: added });
}

/** 选了一部分时，没选的有多少。 */
function unselectedText(intl: IntlInstance, { sources }: LoginOutcome): string | null {
  if (!sources || sources.added === 0) return null;
  if (sources.more) return intl.formatMessage({ id: "connections.login.sourcesMore" });
  return sources.left > 0
    ? intl.formatMessage({ id: "connections.login.sourcesLeft" }, { count: sources.left })
    : null;
}
