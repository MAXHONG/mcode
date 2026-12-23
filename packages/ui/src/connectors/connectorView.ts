import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorGrant,
  ConnectorGrantState,
  ConnectorIssue,
  ConnectorLogin,
  ConnectorsOverview,
} from "@mcode/shared";

export interface ConnectorGroup {
  id: string;
  /** 连接器被停用或移除后为 null，已有账号仍要能退出和移除。 */
  connector: ConnectorDescriptor | null;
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
    accounts: overview.accounts.filter((account) => account.connectorId === id),
    login: overview.logins.find((login) => login.connectorId === id) ?? null,
  });
  return [
    ...overview.connectors.map((connector) => group(connector.id, connector)),
    ...[...orphans].map((id) => group(id, null)),
  ];
}

export function grantStateOf(
  account: ConnectorAccount | null,
  grantId: string,
): ConnectorGrantState["state"] {
  return account?.grants.find((grant) => grant.id === grantId)?.state ?? "missing";
}

/** 还能去申请的授权；等管理员审核的不用再申请一次。 */
export function requestableGrants(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): ConnectorGrant[] {
  return connector.grants.filter((grant) => {
    const state = grantStateOf(account, grant.id);
    return state === "missing" || state === "expired";
  });
}

/** 重新登录时申请原来就有的授权和必须的授权，不顺带多要。 */
export function reloginGrants(connector: ConnectorDescriptor, account: ConnectorAccount): string[] {
  return connector.grants
    .filter((grant) => grant.required || grantStateOf(account, grant.id) !== "missing")
    .map((grant) => grant.id);
}

export interface DocumentGrantGap {
  grant: ConnectorGrant;
  /** 已经申请，等企业管理员审核；这时再去授权一次没有用。 */
  reviewing: boolean;
}

/** 读文档还缺哪一项授权，必须的优先；都有时为 null，说明缺授权不是原因。 */
export function documentGrantGap(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): DocumentGrantGap | null {
  const lacking = connector.grants.filter(
    (grant) => grant.feature === "documents" && grantStateOf(account, grant.id) !== "granted",
  );
  const grant = lacking.find(({ required }) => required) ?? lacking[0];
  return grant ? { grant, reviewing: grantStateOf(account, grant.id) === "pending-review" } : null;
}

/** 到了用户自己设的每月上限，不是平台的额度；服务用同一个错误码，靠 detail 区分。 */
export function isOwnBudget(issue: ConnectorIssue): boolean {
  return issue.code === "quota-exceeded" && issue.detail === "budget";
}

/** 平台限流、要求等的时间还没到，点“立即同步”也不提前。平台额度用完时服务允许试一次，不在此列。 */
export function isHeldByPlatform({ issue }: ConnectorAccount): boolean {
  return issue?.code === "rate-limited" && (issue.retryAt ?? 0) > Date.now();
}

/** 用户自己退出的。登录失效时服务会带上原因，两种情况要说的话不一样。 */
export function isSignedOutByUser(account: ConnectorAccount): boolean {
  return !account.signedIn && account.issue === null;
}

/** 用户还需要做点什么或等一下的登录；其他两种已经结束。 */
export function isLoginOngoing(login: ConnectorLogin): boolean {
  return login.step.kind !== "succeeded" && login.step.kind !== "failed";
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
