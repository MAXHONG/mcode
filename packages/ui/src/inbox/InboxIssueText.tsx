import type { InboxIssue } from "@mcode/shared";
import { ConnectorIssueText } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { inboxIssueText } from "./inboxErrors.js";
import { useInboxText } from "./inboxText.js";

/** 出错原因。平台那边的问题连同重试时间和追踪号一起显示，和设置 › 连接里的说法一样。 */
export function InboxIssueText({ issue }: { issue: InboxIssue }) {
  const { intl } = useMcodeIntl();
  return issue.connector ? (
    <ConnectorIssueText issue={issue.connector} />
  ) : (
    inboxIssueText(intl, issue)
  );
}

/** 确定没有发出去，加上原因。没有原因的是用户核对后说没有发出。 */
export function InboxSendFailureText({ issue }: { issue: InboxIssue | null }) {
  const text = useInboxText();
  // 平台拒收的说明里已经写了“没有发出”。
  if (issue?.connector?.code === "message-refused") return <InboxIssueText issue={issue} />;
  return (
    <>
      {text("send.failed.title")}
      {issue ? <InboxIssueText issue={issue} /> : text("send.failed.again")}
    </>
  );
}
