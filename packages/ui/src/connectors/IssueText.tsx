import type { ConnectorIssue } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { connectorIssueText } from "./connectorErrors.js";
import { useConnectorFormats } from "./connectorText.js";

/** 到了用户自己设的每月上限，不是平台的额度；服务用同一个错误码，靠 detail 区分。 */
const BUDGET_DETAIL = "budget";

/** 出错原因，加上下一次重试的时间和找平台排查用的追踪号。 */
export function IssueText({ issue }: { issue: ConnectorIssue }) {
  const { intl } = useMcodeIntl();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.issueExtra.${id}` }, values);
  const ownBudget = issue.code === "quota-exceeded" && issue.detail === BUDGET_DETAIL;
  const reason = ownBudget
    ? intl.formatMessage({ id: "connections.issue.budget-reached" })
    : connectorIssueText(intl, issue.code);
  const detail = ownBudget ? undefined : issue.detail;
  return (
    <>
      {issue.retryAt ? text("retry", { reason, time: formats.time(issue.retryAt) }) : reason}
      {detail || issue.traceId ? (
        <span className="block break-all text-ui-sm select-text">
          {[
            detail ? text("detail", { detail }) : null,
            issue.traceId ? text("traceId", { id: issue.traceId }) : null,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </span>
      ) : null}
    </>
  );
}
