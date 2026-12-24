import type { ConnectorDescriptor, ConnectorFeature, ConnectorGrantState } from "@mcode/shared";
import { type AccountRow, readGrants } from "./accountStore.js";
import type { EditingGrant } from "./editing.js";

/**
 * 文档、收消息、发消息、修改文档、评论分开授权，这里按功能判断。accounts.grants 里没有出现的项表示用户没有
 * 勾选；出现而 state 是 missing，说明勾选了但没有拿到，或后来被收回。退出登录后各项都是
 * expired，只用来在重新登录时照样申请。
 */
type GrantHolder = Pick<AccountRow, "grants">;
type GrantState = ConnectorGrantState["state"];

/** 修改和评论只能用在读得到的文档上。 */
const NEEDS_DOCUMENTS: readonly ConnectorFeature[] = ["edit", "comments"];

/** 用户勾选过这一类里的任何一项。 */
export function isChosen(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
  feature: ConnectorFeature,
): boolean {
  const recorded = statesOf(account);
  return grantsFor(descriptor, feature).some((grant) => recorded.has(grant.id));
}

/** 必须的几项都在 accepted 里，并且至少有一项。 */
export function isGranted(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
  feature: ConnectorFeature,
  accepted: readonly GrantState[] = ["granted"],
): boolean {
  const recorded = statesOf(account);
  const held = (id: string) => accepted.includes(recorded.get(id) ?? "missing");
  const grants = grantsFor(descriptor, feature);
  return (
    grants.some((grant) => held(grant.id)) &&
    grants.every((grant) => !grant.required || held(grant.id))
  );
}

/** 等管理员审核的也要偶尔试一次，审核通过后才能自动开始。 */
export function canReceive(descriptor: ConnectorDescriptor, account: GrantHolder): boolean {
  return isGranted(descriptor, account, "messages", ["granted", "pending-review"]);
}

/** 选了某一类功能，却没有带上这一类必须的项，账号里也还没有。只看用到的那几类。 */
export function omitsRequired(
  descriptor: ConnectorDescriptor,
  requested: readonly string[],
  account: GrantHolder | null,
): boolean {
  const recorded = account ? statesOf(account) : new Map<string, GrantState>();
  const has = (id: string) =>
    requested.includes(id) || (recorded.get(id) ?? "missing") !== "missing";
  const features = new Set(
    descriptor.grants.filter(({ id }) => requested.includes(id)).map(({ feature }) => feature),
  );
  if (NEEDS_DOCUMENTS.some((feature) => features.has(feature))) {
    if (!grantsFor(descriptor, "documents").some(({ id }) => has(id))) return true;
    features.add("documents");
  }
  return descriptor.grants.some(
    ({ id, feature, required }) => required && features.has(feature) && !has(id),
  );
}

/**
 * 公司文档助手用到的一类授权合起来怎么样，还要补哪几项。只看必须的几项，全是可选的才都看。修改和评论还要
 * 先能读：账号里没有文档授权时一起补上，否则 beginLogin 不接受。
 */
export function editingGrant(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
  feature: "documents" | "edit" | "comments",
): EditingGrant {
  if (isGranted(descriptor, account, feature)) return { state: "granted", grants: [] };
  const lacking = lackingGrants(descriptor, account, feature);
  const states = lacking.map(({ state }) => state);
  const readFirst = NEEDS_DOCUMENTS.includes(feature) && lacking.length > 0;
  const documents = readFirst ? editingGrant(descriptor, account, "documents").grants : [];
  return {
    state: (["pending-review", "expired"] as const).find((s) => states.includes(s)) ?? "missing",
    grants: [...documents, ...lacking.map(({ id }) => id)],
  };
}

export function readingGrants(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
): ConnectorGrantState[] {
  const recorded = statesOf(account);
  return grantsFor(descriptor, "documents").map(({ id }) => ({
    id,
    state: recorded.get(id) ?? "missing",
  }));
}

/**
 * 还没有拿到过的、第一次连接就要的可选项，例如列出知识库：第一次登录只做了一半，还没有替用户选过知识库。
 * 过期的、在等审核的是拿到过或申请过的，不算。
 */
export function untriedInitial(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
): ReadonlySet<string> {
  const recorded = statesOf(account);
  return new Set(
    grantsFor(descriptor, "documents")
      .filter(({ id, initial, required }) => {
        const state = recorded.get(id) ?? "missing";
        return initial === true && !required && state === "missing";
      })
      .map(({ id }) => id),
  );
}

function lackingGrants(
  descriptor: ConnectorDescriptor,
  account: GrantHolder,
  feature: ConnectorFeature,
): ConnectorGrantState[] {
  const recorded = statesOf(account);
  const grants = grantsFor(descriptor, feature);
  const required = grants.filter((grant) => grant.required);
  return (required.length > 0 ? required : grants)
    .map(({ id }) => ({ id, state: recorded.get(id) ?? "missing" }))
    .filter(({ state }) => state !== "granted");
}

function grantsFor(descriptor: ConnectorDescriptor, feature: ConnectorFeature) {
  return descriptor.grants.filter((grant) => grant.feature === feature);
}

function statesOf(account: GrantHolder): Map<string, GrantState> {
  return new Map(readGrants(account).map(({ id, state }) => [id, state]));
}
