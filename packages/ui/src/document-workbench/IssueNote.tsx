import type { ConnectorIssue } from "@mcode/shared";
import { ConnectorIssueText } from "@/connectors/index.js";
import { BlockedByAdmin } from "./BlockedByAdmin.js";

/** 出错原因。改文档时不会自动再试，不能带上后台同步用的“几点会自动再试”。 */
export function IssueNote({
  issue,
  connector,
}: {
  issue: ConnectorIssue;
  connector: string | null;
}) {
  if (issue.code === "blocked-by-admin") return <BlockedByAdmin connector={connector} />;
  return <ConnectorIssueText issue={{ ...issue, retryAt: undefined }} />;
}
