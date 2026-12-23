import type { ConnectorDescriptor, ConnectorFeature, ConnectorGrantState } from "@mcode/shared";
import { type AccountRow, readGrants } from "./accountStore.js";

/**
 * 文档、收消息、发消息分开授权，这里按功能判断。accounts.grants 里没有出现的项表示用户没有
 * 勾选；出现而 state 是 missing，说明勾选了但没有拿到，或后来被收回。退出登录后各项都是
 * expired，只用来在重新登录时照样申请。
 */
type GrantHolder = Pick<AccountRow, "grants">;
type GrantState = ConnectorGrantState["state"];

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
  const features = new Set(
    descriptor.grants.filter(({ id }) => requested.includes(id)).map(({ feature }) => feature),
  );
  return descriptor.grants.some(
    ({ id, feature, required }) =>
      required &&
      features.has(feature) &&
      !requested.includes(id) &&
      (recorded.get(id) ?? "missing") === "missing",
  );
}

function grantsFor(descriptor: ConnectorDescriptor, feature: ConnectorFeature) {
  return descriptor.grants.filter((grant) => grant.feature === feature);
}

function statesOf(account: GrantHolder): Map<string, GrantState> {
  return new Map(readGrants(account).map(({ id, state }) => [id, state]));
}
