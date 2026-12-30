import {
  compareSemverVersions,
  type ConnectorDescriptor,
  type ConnectorPluginEntry,
  type ConnectorText,
} from "@mcode/shared";
import type { Approval } from "./approvals.js";
import { reasons } from "./reasons.js";

/** 一个可以运行的连接器现在的样子：用户要确认的就是这些。 */
export interface ConnectorOffer {
  descriptor: ConnectorDescriptor;
  digest: string;
  version: string;
  author: string | null;
  /** 市场地址的摘要；不知道时为 null。 */
  origin: string | null;
  /** 插件装在哪里的摘要。 */
  location: string;
  hosts: readonly string[];
  pluginName: string;
  modified: boolean;
}

export interface Judgement {
  state: "pending" | "declined" | "allowed" | "changed";
  added: ConnectorPluginEntry["added"];
  previousAuthor?: string | null;
  reason: ConnectorText | null;
  /** 允许仍然有效，但版本升了。 */
  upgraded: boolean;
}

const UNCHANGED = { added: { grants: [], hosts: [] }, reason: null, upgraded: false };

/** 装好以后被改过：版本没有变，内容却和用户上次看过的不一样。用户允许了也还是算，直到重新安装。 */
export function isModified(
  { version, digest }: Pick<ConnectorOffer, "version" | "digest">,
  approval: Approval | undefined,
): boolean {
  if (!approval || approval.decision === "uninstalled" || approval.version !== version)
    return false;
  return approval.digest !== digest || approval.modified === true;
}

/** 现在的这一份，和用户允许过的那一份比。 */
export function judge(offer: ConnectorOffer, approval: Approval | undefined): Judgement {
  if (!approval || approval.decision === "uninstalled") return { state: "pending", ...UNCHANGED };
  // 说过不允许的，换了版本也不再打扰；用户随时可以改主意。
  if (approval.decision === "declined") return { state: "declined", ...UNCHANGED };
  // 停用名单会随市场一起被移除，也可能读不到；停用过的这一份不能因此自己又运行起来。
  if (approval.digest === offer.digest)
    return { state: approval.decision === "stopped" ? "pending" : "allowed", ...UNCHANGED };

  const added = {
    grants: offer.descriptor.grants
      .filter(({ id, feature }) =>
        approval.grants.every((grant) => grant.id !== id || grant.feature !== feature),
      )
      .map(({ id }) => id),
    hosts: offer.hosts.filter((host) => !approval.hosts.includes(host)),
    ...(usesPlatformSearch(offer) && !approval.search ? { search: true as const } : {}),
  };
  const changed = { state: "changed" as const, added, reason: null, upgraded: false };
  if (approval.author !== offer.author) return { ...changed, previousAuthor: approval.author };
  if (approval.origin !== null && offer.origin !== null && approval.origin !== offer.origin)
    return { ...changed, reason: reasons.differentSource() };
  if (added.grants.length + added.hosts.length > 0 || added.search) return changed;

  const order = compareSemverVersions(offer.version, approval.version);
  if (order === 1) return { state: "allowed", ...UNCHANGED, upgraded: true };
  // 换回旧版本可能把修好的漏洞带回来，要用户自己点头。版本没变或看不懂的，内容变了同样停下。
  if (order === -1) return { ...changed, reason: reasons.olderVersion(approval.version) };
  return {
    ...changed,
    reason: order === null ? reasons.unknownVersion(offer.version) : reasons.sameVersion(),
  };
}

/** 提问时会不会把检索词发给平台。 */
function usesPlatformSearch({ descriptor }: ConnectorOffer): boolean {
  return descriptor.capabilities.documents?.search === true;
}

export function toApproval(
  offer: ConnectorOffer,
  decision: "allowed" | "declined",
  decidedAt: number,
): Approval {
  return {
    decision,
    digest: offer.digest,
    version: offer.version,
    author: offer.author,
    origin: offer.origin,
    location: offer.location,
    grants: offer.descriptor.grants.map(({ id, feature }) => ({ id, feature })),
    hosts: [...offer.hosts],
    search: usesPlatformSearch(offer),
    decidedAt,
    pluginName: offer.pluginName,
    ...(offer.modified ? { modified: true } : {}),
    descriptor: offer.descriptor,
  };
}
