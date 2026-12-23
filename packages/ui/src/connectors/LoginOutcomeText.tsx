import { ChevronRightIcon } from "lucide-react";
import type { ConnectorDescriptor } from "@mcode/shared";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, type LoginOutcome } from "./connectionsController.js";
import { useGrantNames } from "./connectorText.js";
import { grantStateOf } from "./connectorView.js";
import { IssueText } from "./IssueText.js";

/** 登录成功但有话要说：少了哪些授权和原因、不能确认是谁、平台给的说明。都没有时不显示。 */
export function LoginOutcomeText({
  connector,
  accountId,
  outcome,
}: {
  connector: ConnectorDescriptor;
  accountId: string;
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
  const account = overview.accounts.find(({ id }) => id === accountId) ?? null;
  const isReviewing = (id: string) => grantStateOf(account, id) === "pending-review";
  const reviewing = outcome.missingGrants.filter(isReviewing);
  const missing = outcome.missingGrants.filter((id) => !isReviewing(id));
  return (
    <>
      {reviewing.length > 0 ? <p className="mt-1">{text("grant.reviewing", reviewing)}</p> : null}
      {missing.length > 0 ? <p className="mt-1">{text("login.missingGrants", missing)}</p> : null}
      {outcome.issue ? (
        <div className="mt-1">
          {/* 通用的说法是“原来的连接没有改动”，而这次登录已经成功，只有这一项没保存。 */}
          {outcome.issue.code === "account-mismatch" ? (
            text("login.grantMismatch")
          ) : (
            <IssueText issue={outcome.issue} />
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
