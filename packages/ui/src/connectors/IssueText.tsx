import type { ConnectorIssue } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { AdminRequest, needsAdminRequest } from "./AdminRequest.js";
import { connectorDetailText, connectorIssueText } from "./connectorErrors.js";
import { useConnectorFormats } from "./connectorText.js";

/**
 * 出错原因，加上下一次重试的时间、找平台排查用的追踪号；要管理员放行时，再给一段可以转发的话。
 * 全部用行内元素，可以放在段落里。
 */
export function IssueText({ issue }: { issue: ConnectorIssue }) {
  const { intl } = useMcodeIntl();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.issueExtra.${id}` }, values);
  const reason = connectorIssueText(intl, issue);
  // 已经写进原因里的不再重复。
  const detail = connectorDetailText(intl, issue) === null ? issue.detail : undefined;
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
      {needsAdminRequest(issue) ? (
        <AdminRequest
          // 三层设置是一层一层拦的，只开这一层，下次会卡在下一层，因此每次都把要开的写全。
          message={intl.formatMessage(
            { id: "connections.admin.message" },
            {
              situation: intl.formatMessage({ id: `connections.admin.situation.${issue.detail}` }),
            },
          )}
          effective={intl.formatMessage({ id: "connections.admin.effective" })}
        />
      ) : null}
    </>
  );
}
