import { MessageSquareTextIcon } from "lucide-react";
import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorIssue,
  ConnectorMessagesState,
} from "@mcode/shared";
import { TID_CONNECTIONS_ACCOUNT_MESSAGES, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, type PanelTone } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { neededGrants, requestableGrants } from "./connectorGrants.js";
import { useConnectorFormats } from "./connectorText.js";
import { isOwnBudget } from "./connectorView.js";
import { IssueText } from "./IssueText.js";
import { OpenInboxButton } from "./OpenInboxButton.js";

/** 收消息的状态。和同步文档互不影响，出错和等待时间都单独显示。 */
export function AccountMessages({
  connector,
  account,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { show } = useConnections();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.messages.${id}` }, values);
  const { messages } = account;
  const status = messages
    ? receivingStatus(messages)
    : { messageId: "notAuthorized", tone: "neutral" as const };
  const issue = shownIssue(connector, account);

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2.5"
      data-testid={testId(TID_CONNECTIONS_ACCOUNT_MESSAGES, account.id)}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <MessageSquareTextIcon
              className="size-4 shrink-0 text-foreground-subtle"
              aria-hidden="true"
            />
            <span className="text-ui-base text-foreground">{text("title")}</span>
            <PanelChip tone={status.tone}>{text(status.messageId)}</PanelChip>
          </div>
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">
            {messages
              ? receivingFacts(connector, account, messages, text, formats.time).join(" · ")
              : text("notAuthorizedNote")}
          </p>
        </div>
        {messages ? (
          <OpenInboxButton variant="outline" />
        ) : account.signedIn ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => show({ kind: "connect", connector, account, features: ["messages"] })}
          >
            {text("authorize")}
          </Button>
        ) : null}
      </div>
      {issue ? (
        <div className="break-words text-ui-sm text-warning-surface-foreground">
          <IssueText issue={issue} />
        </div>
      ) : null}
    </div>
  );
}

/** 账号上面已经说过的这里不重复：带“补授权”的提示，和到了每月上限（同步、收消息共用一个）。 */
function shownIssue(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): ConnectorIssue | null {
  const issue = account.messages?.issue ?? null;
  if (!issue || !account.signedIn) return issue;
  const asked =
    issue.code === "permission-missing" &&
    neededGrants(connector, account).some((grant) => grant.feature === "messages");
  const budgetNoted = isOwnBudget(issue) && account.issue !== null && isOwnBudget(account.issue);
  return asked || budgetNoted ? null : issue;
}

function receivingStatus({ receiving, issue }: ConnectorMessagesState): {
  messageId: string;
  tone: PanelTone;
} {
  if (issue) return { messageId: "attention", tone: "warning" };
  return { messageId: receiving, tone: "neutral" };
}

function receivingFacts(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
  messages: ConnectorMessagesState,
  text: (id: string, values?: Record<string, string>) => string,
  time: (timestamp: number) => string,
): string[] {
  const facts = [
    messages.checkedAt === null
      ? text("neverChecked")
      : text("checked", { time: time(messages.checkedAt) }),
  ];
  const poll = connector.capabilities.messages?.pollSeconds;
  if (messages.receiving === "polling" && poll) {
    facts.push(text("interval", { minutes: String(Math.max(1, Math.round(poll.idle / 60))) }));
  }
  // 退出登录后所有授权都要重新拿，这时单说发消息会让人以为原来没有授权。
  if (
    account.signedIn &&
    requestableGrants(connector, account).some((grant) => grant.feature === "send")
  ) {
    facts.push(text("receiveOnly"));
  }
  return facts;
}
