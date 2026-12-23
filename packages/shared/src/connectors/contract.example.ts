import type { ConnectorAccount, ConnectorDescriptor } from "./contract.js";

/** 示例：用到的功能里，还有哪些必须的授权没有完成。没有用到的功能不算。 */
export function missingRequiredGrants(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): string[] {
  const states = new Map(account.grants.map((grant) => [grant.id, grant.state]));
  const used = new Set(
    connector.grants.filter(({ id }) => states.has(id)).map(({ feature }) => feature),
  );
  return connector.grants
    .filter(
      ({ id, feature, required }) => required && used.has(feature) && states.get(id) !== "granted",
    )
    .map(({ id }) => id);
}
