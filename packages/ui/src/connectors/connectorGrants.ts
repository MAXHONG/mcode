import type {
  ConnectorAccount,
  ConnectorDescriptor,
  ConnectorFeature,
  ConnectorGrant,
  ConnectorGrantState,
  ConnectorLogin,
  ConnectorLoginStep,
} from "@mcode/shared";
import { isToolUnsupported } from "./connectorView.js";

type GrantState = ConnectorGrantState["state"];

/** 授权在界面上按这几类分组。 */
export const GRANT_FEATURES: readonly ConnectorFeature[] = [
  "documents",
  "edit",
  "comments",
  "messages",
  "send",
];

/** 前一类要靠后一类才能用：发消息前要先能看到对话，修改和评论前要先能读文档。 */
const RELIES_ON: readonly (readonly [ConnectorFeature, ConnectorFeature])[] = [
  ["edit", "documents"],
  ["comments", "documents"],
  ["send", "messages"],
];

export function grantStateOf(account: ConnectorAccount | null, grantId: string): GrantState {
  return account?.grants.find((grant) => grant.id === grantId)?.state ?? "missing";
}

/** 一组里几项状态不同时，先说需要用户留意的；必须的没有拿到，这一组就还不能用。 */
export function featureStateOf(
  account: ConnectorAccount,
  grants: readonly ConnectorGrant[],
): GrantState {
  const states = grants.map((grant) => grantStateOf(account, grant.id));
  if (states.includes("expired")) return "expired";
  if (grants.some((grant, index) => grant.required && states[index] === "missing")) {
    return "missing";
  }
  return (["pending-review", "granted"] as const).find((s) => states.includes(s)) ?? "missing";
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

/** 第一次连接直接申请的几项。为空的（插件带来的都是）要先看说明，由用户自己选。 */
export function initialGrants(connector: ConnectorDescriptor): string[] {
  return connector.grants.filter((grant) => grant.initial).map((grant) => grant.id);
}

/**
 * 真的收过消息，或已经拿到授权、正要开始收。勾选过、却一直没拿到授权或没被管理员放行的，和没有开启一样：
 * 不当作问题提醒，重新登录和补别的授权时也不顺带再申请。
 */
export function receivesMessages({ signedIn, messages }: ConnectorAccount): boolean {
  if (!messages) return false;
  const refused =
    messages.issue?.code === "permission-missing" || messages.issue?.code === "blocked-by-admin";
  return messages.checkedAt !== null || (signedIn && !refused);
}

/** 第一次就要、又不是必须的：能列出有哪些知识库。没有它也能同步，只是不知道还有别的可以选。 */
export function listsSources({ feature, initial, required }: ConnectorGrant): boolean {
  return feature === "documents" && initial === true && !required;
}

/** 收消息和发消息，不管文档。 */
export function isMessaging({ feature }: ConnectorGrant): boolean {
  return feature === "messages" || feature === "send";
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
      (receivesMessages(account) || !isMessaging(grant)) &&
      (grantStateOf(account, grant.id) === "expired" ||
        (grant.required && usesFeature(connector, account, grant.feature))),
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
        (receivesMessages(account) || !isMessaging(grant)) &&
        (recorded.has(grant.id) ||
          (grant.required && usesFeature(connector, account, grant.feature))),
    )
    .map((grant) => grant.id);
}

/**
 * 打开授权选择时先勾好的项。第一次连接勾连接器标了默认的，没有标的勾文档；补授权时勾上缺的，以及用户点进来
 * 要加的那几类。
 */
export function initialChoice(
  connector: ConnectorDescriptor,
  account: ConnectorAccount | null,
  features: readonly ConnectorFeature[],
): ReadonlySet<string> {
  if (!account) {
    const initial = initialGrants(connector);
    return initial.length > 0 ? new Set(initial) : idsOf(grantsOf(connector, "documents"));
  }
  const wanted = requestableGrants(connector, account).filter((grant) =>
    features.includes(grant.feature),
  );
  return withGrants(
    { connector, account, chosen: idsOf(neededGrants(connector, account)) },
    wanted,
  );
}

/** 正在选择的授权。 */
export interface GrantChoice {
  connector: ConnectorDescriptor;
  account: ConnectorAccount | null;
  chosen: ReadonlySet<string>;
}

/** 同一类里必须的几项跟着一起勾；要靠另一类才能用、而那一类一项都没有的，也一起勾。 */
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
  for (const [feature, base] of RELIES_ON) {
    if (!features.has(feature) || grantsOf(connector, base).some(active)) continue;
    add(grantsOf(connector, base));
  }
  return next;
}

/** 取消了一类，要靠它才能用的也一起取消。 */
export function withoutGrants(
  { connector, account, chosen }: GrantChoice,
  removed: readonly ConnectorGrant[],
): ReadonlySet<string> {
  const next = new Set(chosen);
  for (const grant of removed) next.delete(grant.id);
  const active = (grant: ConnectorGrant) => isActive({ connector, account, chosen: next }, grant);
  for (const [feature, base] of RELIES_ON) {
    if (grantsOf(connector, base).some(active)) continue;
    for (const grant of grantsOf(connector, feature)) next.delete(grant.id);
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
  /** 第一次连接，不是重新登录或补授权。 */
  first: boolean;
  /** 能同步文档了，却还没有东西在同步：要用户自己选。 */
  chooseSources: boolean;
  /** 只补了能列出知识库的授权：可以去加别的了。整个重新登录的不算，原来加过的都还在。 */
  moreSources: boolean;
  /** 可以接着申请的：这次没有拿到，也不是在等审核或要管理员先放行的。 */
  resumable: string[];
  /** 授权了收消息，可以去收件箱看。 */
  openInbox: boolean;
  /** 想连接另一个账号，登录的却是已经连接的，没有增加。 */
  alreadyConnected: boolean;
};

/** 只看这次申请并拿到的授权。before 是要连接另一个账号时已经有的账号。 */
export function loginOutcome(
  connector: ConnectorDescriptor,
  login: ConnectorLogin,
  accounts: readonly ConnectorAccount[],
  before: readonly ConnectorAccount[] = [],
): LoginOutcome | null {
  const { step } = login;
  if (step.kind !== "succeeded") return null;
  const obtained = connector.grants.filter(
    (grant) => login.grants.includes(grant.id) && !step.missingGrants.includes(grant.id),
  );
  const obtainedDocuments = obtained.filter(({ feature }) => feature === "documents");
  const account = accounts.find((item) => item.id === step.accountId) ?? null;
  const first = login.accountId === null;
  return {
    ...step,
    first,
    // 自动选过的以这次的结果为准：概况可能还没有刷新，看起来像一个来源都没有。
    chooseSources: step.sources
      ? step.sources.added === 0
      : obtainedDocuments.length > 0 && (account?.sources.length ?? 0) === 0,
    // 已经替他选好的，旁边有“更改”，不再请他去选一遍。
    moreSources:
      !first &&
      !step.sources &&
      obtainedDocuments.some(listsSources) &&
      !obtainedDocuments.some(({ required }) => required),
    resumable:
      step.issue && (step.issue.code === "blocked-by-admin" || isToolUnsupported(step.issue))
        ? []
        : step.missingGrants.filter((id) => grantStateOf(account, id) !== "pending-review"),
    openInbox: obtained.some(({ feature }) => feature === "messages"),
    alreadyConnected: before.some(({ id }) => id === step.accountId),
  };
}

/** 除了成功以外，还有要用户看到的话。 */
export function hasRemarks(outcome: LoginOutcome): boolean {
  const { missingGrants, issue, note, unverified, alreadyConnected, openInbox } = outcome;
  return Boolean(
    missingGrants.length > 0 || issue || note || unverified || alreadyConnected || openInbox,
  );
}

function idsOf(grants: readonly ConnectorGrant[]): ReadonlySet<string> {
  return new Set(grants.map((grant) => grant.id));
}
