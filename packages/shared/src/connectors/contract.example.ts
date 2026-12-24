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

/** 示例：第一次连接默认申请的授权；空数组表示要先让用户选。 */
export function initialGrants(connector: ConnectorDescriptor): string[] {
  return connector.grants.filter(({ initial }) => initial).map(({ id }) => id);
}
