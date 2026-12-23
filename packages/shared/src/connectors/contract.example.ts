import type { ConnectorAccount, ConnectorDescriptor } from "./contract.js";

/** 示例：还有哪些必须的授权没有完成。 */
export function missingRequiredGrants(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): string[] {
  const granted = new Set(
    account.grants.filter((grant) => grant.state === "granted").map((grant) => grant.id),
  );
  return connector.grants
    .filter((grant) => grant.required && !granted.has(grant.id))
    .map((grant) => grant.id);
}
