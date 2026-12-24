import type { AssistantTask } from "@mcode/shared";
import type { ConnectorSignInRequest } from "@/connectors/index.js";

/** 停住的那一篇用的是哪个账号。 */
export function accountOf(task: AssistantTask): ConnectorSignInRequest | null {
  if (task.stop?.reason !== "connector") return null;
  const { account } = task.stop;
  if (account)
    return { connectorId: account.connector, accountId: account.accountId, grants: null };
  const wanted = task.stop.document;
  const document =
    task.documents.find(({ title }) => title === wanted) ??
    task.documents.find(({ role }) => role === "target");
  return document?.connector
    ? { connectorId: document.connector, accountId: document.accountId, grants: null }
    : null;
}

/** 停住了，重新登录这个产品就能继续：登录失效，或者少一项授权。 */
export function waitsForSignIn(task: AssistantTask, connectorId: string): boolean {
  if (task.state !== "stopped" || task.stop?.reason !== "connector") return false;
  const { code } = task.stop.issue;
  return (
    (code === "signed-out" || code === "permission-missing") &&
    accountOf(task)?.connectorId === connectorId
  );
}
