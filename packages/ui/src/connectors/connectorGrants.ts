import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorFeature,
  ConnectorGrant,
  ConnectorGrantState,
  ConnectorLogin,
  ConnectorLoginStep,
} from "@mcode/shared";

type GrantState = ConnectorGrantState["state"];

/** 授权在界面上按这几类分组。 */
export const GRANT_FEATURES: readonly ConnectorFeature[] = ["documents", "messages", "send"];

export function grantStateOf(account: ConnectorAccount | null, grantId: string): GrantState {
  return account?.grants.find((grant) => grant.id === grantId)?.state ?? "missing";
}

/** 用户给这个账号勾选过这一类。账号的 grants 里没有出现的项，表示从来没有勾选。 */
function usesFeature(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
  feature: ConnectorFeature,
): boolean {
  const recorded = new Set(account.grants.map((grant) => grant.id));
  return grantsOf(connector, feature).some((grant) => recorded.has(grant.id));
}

/** 还能加上一类从来没有用过的，例如只同步过文档的账号加收消息：它的说明用户还没有看过。 */
export function canAddFeature(connector: ConnectorDescriptor, account: ConnectorAccount): boolean {
  return requestableGrants(connector, account).some(
    (grant) => !usesFeature(connector, account, grant.feature),
  );
}

/** 只用消息的账号不提文档，也不催着选知识库。连接器已经不在时，账号里只可能有文档。 */
export function usesDocuments(
  connector: ConnectorDescriptor | null,
  account: ConnectorAccount,
): boolean {
  return (
    connector === null || account.sources.length > 0 || usesFeature(connector, account, "documents")
  );
}

/** 已经拿到，或已经申请、在等审核：都不用再申请一次。 */
function isHeld(state: GrantState): boolean {
  return state === "granted" || state === "pending-review";
}

export function requestableGrants(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): ConnectorGrant[] {
  return connector.grants.filter((grant) => !isHeld(grantStateOf(account, grant.id)));
}

/**
 * 在用的功能缺了必须的授权，或者给过又过期了。没有勾选的功能和可选的项是用户自己选的，不算缺。
 */
export function neededGrants(
  connector: ConnectorDescriptor,
  account: ConnectorAccount,
): ConnectorGrant[] {
  return requestableGrants(connector, account).filter(
    (grant) =>
      grantStateOf(account, grant.id) === "expired" ||
      (grant.required && usesFeature(connector, account, grant.feature)),
  );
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
  const lacking = grantsOf(connector, "documents").filter(
    (grant) => grantStateOf(account, grant.id) !== "granted",
  );
  const grant = lacking.find(({ required }) => required) ?? lacking[0];
  return grant ? { grant, reviewing: grantStateOf(account, grant.id) === "pending-review" } : null;
}

/** 重新登录时申请原来勾选过的，不顺带多要。没有记录时返回空，要请用户重新选。 */
export function reloginGrants(connector: ConnectorDescriptor, account: ConnectorAccount): string[] {
  const recorded = new Set(account.grants.map((grant) => grant.id));
  return connector.grants
    .filter(
      (grant) =>
        recorded.has(grant.id) ||
        (grant.required && usesFeature(connector, account, grant.feature)),
    )
    .map((grant) => grant.id);
}

/**
 * 打开授权选择时先勾好的项。第一次连接只勾文档；补授权时勾上缺的，以及用户点进来要加的那几类。
 */
export function initialChoice(
  connector: ConnectorDescriptor,
  account: ConnectorAccount | null,
  features: readonly ConnectorFeature[],
): ReadonlySet<string> {
  if (!account) return idsOf(grantsOf(connector, "documents"));
  const wanted = requestableGrants(connector, account).filter((grant) =>
    features.includes(grant.feature),
  );
  return idsOf([...neededGrants(connector, account), ...wanted]);
}

/** 正在选择的授权。 */
export interface GrantChoice {
  connector: ConnectorDescriptor;
  account: ConnectorAccount | null;
  chosen: ReadonlySet<string>;
}

/** 发消息前要先能看到对话：勾选发消息会带上收消息；同一类里必须的几项跟着一起勾。 */
export function withGrants(
  { connector, account, chosen }: GrantChoice,
  added: readonly ConnectorGrant[],
): ReadonlySet<string> {
  const next = new Set(chosen);
  const active = (grant: ConnectorGrant) => isActive({ connector, account, chosen: next }, grant);
  const add = (grants: readonly ConnectorGrant[]) => {
    for (const grant of grants) if (!active(grant)) next.add(grant.id);
  };
  const features = new Set(added.map((grant) => grant.feature));
  add(added);
  add(connector.grants.filter((grant) => grant.required && features.has(grant.feature)));
  if (features.has("send") && !grantsOf(connector, "messages").some(active)) {
    add(grantsOf(connector, "messages"));
  }
  return next;
}

/** 不再收消息时，也不能发消息。 */
export function withoutGrants(
  { connector, account, chosen }: GrantChoice,
  removed: readonly ConnectorGrant[],
): ReadonlySet<string> {
  const next = new Set(chosen);
  for (const grant of removed) next.delete(grant.id);
  const active = (grant: ConnectorGrant) => isActive({ connector, account, chosen: next }, grant);
  if (!grantsOf(connector, "messages").some(active)) {
    for (const grant of grantsOf(connector, "send")) next.delete(grant.id);
  }
  return next;
}

/** 已经拿到、在等审核，或者这次勾上了。 */
export function isActive({ account, chosen }: GrantChoice, grant: ConnectorGrant): boolean {
  return chosen.has(grant.id) || isHeld(grantStateOf(account, grant.id));
}

export function grantsOf(
  connector: ConnectorDescriptor,
  feature: ConnectorFeature,
): ConnectorGrant[] {
  return connector.grants.filter((grant) => grant.feature === feature);
}

/** 登录成功后要告诉用户的，和接着能做的事。 */
export type LoginOutcome = Extract<ConnectorLoginStep, { kind: "succeeded" }> & {
  /** 授权了文档，还没有选过知识库。 */
  chooseSources: boolean;
  /** 授权了收消息，可以去收件箱看。 */
  openInbox: boolean;
};

/** 只看这次申请并拿到的授权。 */
export function loginOutcome(
  connector: ConnectorDescriptor,
  login: ConnectorLogin,
  accounts: readonly ConnectorAccount[],
): LoginOutcome | null {
  const { step } = login;
  if (step.kind !== "succeeded") return null;
  const obtained = (feature: ConnectorFeature) =>
    grantsOf(connector, feature).some(
      (grant) => login.grants.includes(grant.id) && !step.missingGrants.includes(grant.id),
    );
  const account = accounts.find((item) => item.id === step.accountId);
  return {
    ...step,
    chooseSources: obtained("documents") && (account?.sources.length ?? 0) === 0,
    openInbox: obtained("messages"),
  };
}

function idsOf(grants: readonly ConnectorGrant[]): ReadonlySet<string> {
  return new Set(grants.map((grant) => grant.id));
}
