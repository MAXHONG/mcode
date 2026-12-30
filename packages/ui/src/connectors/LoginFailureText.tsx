import type { ConnectorIssue, ConnectorLogin } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { isAvailable } from "./connectorView.js";
import { IssueText } from "./IssueText.js";
import { isPluginConnector } from "./plugins/pluginConnectorView.js";

/**
 * 登录为什么没有成。插件停用、更新时登录会断掉，这个结果一直留着：连接器又能用了以后，
 * 不能再写“现在没有运行”。
 */
export function LoginFailureText({
  login: { connectorId },
  issue,
}: {
  login: ConnectorLogin;
  issue: ConnectorIssue;
}) {
  const { intl } = useMcodeIntl();
  const { overview } = useConnections();
  const wasCutOff =
    isPluginConnector(connectorId) &&
    isAvailable(overview, connectorId) &&
    !issue.detail &&
    (issue.code === "connector-disabled" || issue.code === "interrupted");
  return wasCutOff ? (
    <>{intl.formatMessage({ id: "connections.plugins.loginCutOff" })}</>
  ) : (
    <IssueText issue={issue} />
  );
}
