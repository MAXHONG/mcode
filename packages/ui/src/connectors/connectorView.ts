import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorIssue,
  ConnectorLogin,
  ConnectorsOverview,
} from "@mcode/shared";

export interface ConnectorGroup {
  id: string;
  /** 查不到说明时为 null，已有账号仍要能退出和移除。 */
  connector: ConnectorDescriptor | null;
  /** 见 isAvailable。 */
  available: boolean;
  accounts: ConnectorAccount[];
  login: ConnectorLogin | null;
}

export function groupByConnector(overview: ConnectorsOverview): ConnectorGroup[] {
  const known = new Set(overview.connectors.map((connector) => connector.id));
  const orphans = new Set(
    overview.accounts.map((account) => account.connectorId).filter((id) => !known.has(id)),
  );
  const group = (id: string, connector: ConnectorDescriptor | null): ConnectorGroup => ({
    id,
    connector,
    available: isAvailable(overview, id),
    accounts: overview.accounts.filter((account) => account.connectorId === id),
    login: overview.logins.find((login) => login.connectorId === id) ?? null,
  });
  return [
    ...overview.connectors.map((connector) => group(connector.id, connector)),
    ...[...orphans].map((id) => group(id, null)),
  ];
}

/** 不是的不能登录，也不运行：带来它的插件停用了、等用户允许或已经卸载。 */
export function isAvailable(
  { connectors, unavailable }: ConnectorsOverview,
  connectorId: string,
): boolean {
  return connectors.some(({ id }) => id === connectorId) && !unavailable?.includes(connectorId);
}

/** 到了用户自己设的每月上限，不是平台的额度；服务用同一个错误码，靠 detail 区分。 */
export function isOwnBudget(issue: ConnectorIssue): boolean {
  return issue.code === "quota-exceeded" && issue.detail === "budget";
}

/**
 * 平台限流、要求等的时间还没到，或者插件里的连接器反复出错被停下：点“立即同步”也不提前。
 * 平台额度用完时服务允许试一次，不在此列。
 */
export function isHeld({ issue }: ConnectorAccount): boolean {
  return (
    (issue?.code === "rate-limited" || issue?.code === "connector-disabled") &&
    (issue.retryAt ?? 0) > Date.now()
  );
}

/** 用户自己退出的。登录失效时服务会带上原因，两种情况要说的话不一样。 */
export function isSignedOutByUser(account: ConnectorAccount): boolean {
  return !account.signedIn && account.issue === null;
}

/** 官方工具没有这个系统的版本：在这台电脑上试多少次都一样。 */
export function isToolUnsupported({ code, detail }: ConnectorIssue): boolean {
  return code === "tool-unavailable" && detail === "unsupported";
}

/** 登录失败后再试一次有没有用。 */
export function canRetryLogin({ step }: ConnectorLogin): boolean {
  return !(step.kind === "failed" && isToolUnsupported(step.issue));
}

/** 用户还需要做点什么或等一下的登录；其他两种已经结束。 */
export function isLoginOngoing(login: ConnectorLogin): boolean {
  return login.step.kind !== "succeeded" && login.step.kind !== "failed";
}

/** 这个连接器正在登录：账号登录到一半就会出现，这时缺的多半马上就补上。 */
export function isSigningIn({ logins }: ConnectorsOverview, connectorId: string): boolean {
  return logins.some((login) => login.connectorId === connectorId && isLoginOngoing(login));
}

export function isWebUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** 登录和授权只打开连接器声明的官方域名（含子域名）的 https 页面。 */
export function isOfficialLoginUrl(value: string, loginHosts: readonly string[]): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return loginHosts.some((allowed) => {
      const official = allowed.toLowerCase();
      return host === official || host.endsWith(`.${official}`);
    });
  } catch {
    return false;
  }
}
