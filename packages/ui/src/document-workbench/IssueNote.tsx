import type { ConnectorIssue } from "@mcode/shared";
import { ConnectorIssueText } from "@/connectors/index.js";

/** 出错原因。改文档时不会自动再试，不能带上后台同步用的“几点会自动再试”。 */
export function IssueNote({ issue }: { issue: ConnectorIssue }) {
  return <ConnectorIssueText issue={{ ...issue, retryAt: undefined }} />;
}
