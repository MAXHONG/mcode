import {
  type ConnectorPluginEntry,
  type ConnectorText,
  MCODE_PLUGINS_MARKETPLACE_ID,
  type McodePluginInfo,
} from "@mcode/shared";
import {
  findPluginRevocation,
  type PluginRevocation,
} from "@mcode/shared/plugin-marketplace-signature";
import type { Approval, Approvals } from "./approvals.js";
import { LOCAL_FOLDER_MARKETPLACE } from "./cliPluginFiles.js";
import type { PackageInspection } from "./inspection.js";
import { type ConnectorOffer, isModified, judge, toApproval } from "./judgement.js";
import { reasons } from "./reasons.js";

/** 界面看到的一项；说明文字还没有选语言。 */
export type InventoryItem = Omit<ConnectorPluginEntry, "reason"> & { reason: ConnectorText | null };

/** 一个启用中的插件连接器。 */
export interface Subject {
  item: InventoryItem;
  /** 用户能决定允许不允许的内容；不能运行的为 null。 */
  offer: ConnectorOffer | null;
  /** 只有允许的才有。 */
  launch: { pluginRoot: string; entry: string } | null;
  /** 允许记录要静默改成的内容：版本升了而允许仍然有效，或者市场要求停用。 */
  amended: Approval | null;
}

const MAX_NAME_CHARS = 200;
const NOTHING_ADDED = { grants: [], hosts: [] };

export function examinePlugin(
  plugin: McodePluginInfo,
  inspection: PackageInspection,
  context: {
    /** 市场地址的摘要。 */
    origin: string | null;
    /** 插件装在哪里的摘要。 */
    location: string;
    marketSigned: boolean;
    approvals: Approvals;
    revocations: readonly PluginRevocation[];
  },
): Subject[] {
  const { digest, root } = inspection;
  const fromMcodeMarket = plugin.marketplace === MCODE_PLUGINS_MARKETPLACE_ID;
  const about = {
    pluginId: plugin.id,
    pluginName: plugin.name,
    version: plugin.version?.slice(0, MAX_NAME_CHARS) ?? "0.0.0",
    author: plugin.author?.trim().slice(0, MAX_NAME_CHARS) || null,
    marketplace: shownMarketplace(plugin.marketplace),
    ...(fromMcodeMarket && context.marketSigned ? { signed: true } : {}),
    digest,
    added: NOTHING_ADDED,
  };
  // 停用名单只管 Mcode 市场自己的插件，同名的别家插件不受影响。
  const revocation = fromMcodeMarket
    ? findPluginRevocation(context.revocations, plugin.name, about.version)
    : undefined;

  return inspection.connectors.map((connector): Subject => {
    const { id } = connector;
    const usable = connector.state === "ok" ? connector : null;
    const declared = {
      descriptor: usable?.descriptor ?? null,
      hosts: [...(usable?.hosts ?? [])],
    };
    const approval = context.approvals.get(id);
    const blocked = (state: InventoryItem["state"], reason: ConnectorText): Subject => ({
      item: { ...about, ...declared, id, state, reason },
      offer: null,
      launch: null,
      amended: null,
    });
    if (revocation)
      return {
        ...blocked("revoked", withFallback(revocation.reason, reasons.revoked())),
        amended: approval ? stopped(approval, digest) : null,
      };
    if (connector.state !== "ok") return blocked(connector.state, connector.reason);

    const { descriptor, entry, hosts } = connector;
    const { author, pluginName, version } = about;
    const modified = isModified({ version, digest }, approval);
    const offer = {
      descriptor,
      digest,
      version,
      author,
      origin: context.origin,
      location: context.location,
      hosts,
      pluginName,
      modified,
    };
    const { upgraded, ...judgement } = judge(offer, approval);
    return {
      item: { ...about, ...declared, id, ...(modified ? { modified } : {}), ...judgement },
      offer,
      launch: judgement.state === "allowed" ? { pluginRoot: root, entry } : null,
      amended: upgraded && approval ? toApproval(offer, "allowed", approval.decidedAt) : null,
    };
  });
}

/** 记下停用的是哪一份内容。没有允许过的不用记。 */
function stopped(approval: Approval, digest: string): Approval | null {
  const { decision } = approval;
  if (decision !== "allowed" && (decision !== "stopped" || approval.digest === digest)) return null;
  return { ...approval, decision: "stopped", digest };
}

/** 插件停用或卸载了，账号还在。 */
export function disabledItem(id: string, approval: Approval, installed: boolean): InventoryItem {
  const pluginId = pluginIdOf(id);
  return {
    id,
    pluginId,
    pluginName: approval.pluginName,
    version: approval.version,
    author: approval.author,
    marketplace: shownMarketplace(pluginId.slice(pluginId.lastIndexOf("@") + 1)),
    state: "disabled",
    ...(installed ? {} : { installed: false }),
    descriptor: approval.descriptor,
    hosts: approval.hosts,
    added: NOTHING_ADDED,
    digest: approval.digest,
    reason: null,
  };
}

export function pluginIdOf(connectorId: string): string {
  return connectorId.slice(0, connectorId.lastIndexOf("/"));
}

function shownMarketplace(marketplace: string): string | null {
  return marketplace === LOCAL_FOLDER_MARKETPLACE ? null : marketplace;
}

function withFallback(text: ConnectorText, fallback: ConnectorText): ConnectorText {
  return {
    "zh-CN": text["zh-CN"].trim() || fallback["zh-CN"],
    "en-US": text["en-US"].trim() || fallback["en-US"],
  };
}
