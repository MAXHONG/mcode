import type { ConnectorFeature, ConnectorPluginEntry, ConnectorText } from "@mcode/shared";
import type { PanelTone } from "@/panel-kit/index.js";
import { FOREIGN_TEXT_LIMIT, foreignText } from "./foreignText.js";

export type PluginConnectorState = ConnectorPluginEntry["state"];

export interface PluginGrantView {
  id: string;
  title: string;
  description: string;
  sends: boolean;
  added: boolean;
}

export interface PluginHostView {
  /** null 表示由用户填写地址。 */
  address: string | null;
  added: boolean;
}

/** 为什么要重新确认。几样都没有时只知道内容变了。 */
export interface PluginChangeView {
  /** 上次允许时的作者，null 表示当时没有写明；作者没换时 author 为 null。 */
  author: { before: string | null } | null;
  grants: string[];
  hosts: PluginHostView[];
  /** 开始会把提问里的检索词发给平台。 */
  search: boolean;
  /** 服务给的其他原因：市场地址换了、退回了更早的版本、版本没变内容变了。 */
  reason: string | null;
}

/** 界面只用这里的文字，不直接读 ConnectorPluginEntry：插件写的都在这里清理过。 */
export interface PluginConnectorView {
  name: string;
  pluginName: string;
  version: string;
  author: string | null;
  /** 市场显示给用户的名字；来自本地文件夹时为 null。 */
  marketplace: string | null;
  signature: "checked" | "modified" | "none" | "local";
  reason: string | null;
  /** 登录时可以只同意其中一部分。 */
  optionalGrants: boolean;
  grants: PluginGrantView[];
  /** 提问时会把检索词发给平台自己的搜索；不会时为 null。 */
  search: { added: boolean } | null;
  /** 能读文档但不支持修改，允许之前要说明；不同步文档时也为 false。 */
  documentsReadOnly: boolean;
  /** 隔多少分钟检查一次文档有没有变化；不同步文档时为 null。 */
  checkMinutes: number | null;
  messages: "none" | "receive" | "send";
  hosts: PluginHostView[];
  change: PluginChangeView | null;
}

const ANY_HOST = "*";

/** 插件带来的连接器 id 是“<插件 id>/<连接器 id>”，内置的没有斜线。 */
export function isPluginConnector(connectorId: string): boolean {
  return connectorId.includes("/");
}

export const STATE_TONE: Record<PluginConnectorState, PanelTone> = {
  pending: "warning",
  changed: "warning",
  declined: "neutral",
  allowed: "neutral",
  disabled: "neutral",
  incompatible: "warning",
  invalid: "danger",
  revoked: "danger",
};

/** 等用户决定的排最前，出了问题的其次。 */
const STATE_RANK: Record<PluginConnectorState, number> = {
  pending: 0,
  changed: 0,
  revoked: 1,
  invalid: 1,
  incompatible: 1,
  disabled: 1,
  allowed: 2,
  declined: 3,
};

export function sortPluginConnectors(
  entries: readonly ConnectorPluginEntry[],
): ConnectorPluginEntry[] {
  return [...entries].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]);
}

export function awaitsDecision(entry: ConnectorPluginEntry): boolean {
  return entry.state === "pending" || entry.state === "changed";
}

/** 能看权限并决定允许不允许；其他状态要先去处理插件本身。 */
export function canReview(entry: ConnectorPluginEntry): boolean {
  return (
    entry.descriptor !== null &&
    (awaitsDecision(entry) || entry.state === "allowed" || entry.state === "declined")
  );
}

export function isUninstalled(entry: ConnectorPluginEntry): boolean {
  return entry.state === "disabled" && entry.installed === false;
}

function changeKind(change: PluginChangeView): "author" | "more" | "other" {
  if (change.author) return "author";
  return change.search || change.grants.length + change.hosts.length > 0 ? "more" : "other";
}

/** 一句话说明现在怎么样、为什么，对应 connections.plugins.note.*。 */
export function noteIdOf(
  entry: ConnectorPluginEntry,
  view: PluginConnectorView,
  accounts: number,
): string {
  if (view.change) return `changed.${changeKind(view.change)}`;
  if (isUninstalled(entry)) return "uninstalled";
  return entry.state === "disabled" && accounts > 0 ? "disabledUsed" : entry.state;
}

function signatureOf(
  { signed, modified }: ConnectorPluginEntry,
  marketplace: string | null,
): PluginConnectorView["signature"] {
  if (marketplace === null) return "local";
  if (!signed) return "none";
  return modified ? "modified" : "checked";
}

export function viewPluginConnector(
  entry: ConnectorPluginEntry,
  textOf: (text: ConnectorText) => string,
  marketplaceNameOf: (id: string) => string,
): PluginConnectorView {
  const label = (value: string) => foreignText(value, FOREIGN_TEXT_LIMIT.label);
  const optionalLabel = (value: string | null) => (value ? label(value) || null : null);
  const host = (value: string): PluginHostView => ({
    address: value.trim() === ANY_HOST ? null : foreignText(value, FOREIGN_TEXT_LIMIT.address),
    added: entry.state === "changed" && entry.added.hosts.includes(value),
  });
  const declared = entry.descriptor?.grants ?? [];
  const documents = entry.descriptor?.capabilities.documents;
  const searchAdded = entry.state === "changed" && entry.added.search === true;
  const grants = declared.map((grant) => ({
    id: grant.id,
    title: label(textOf(grant.title)) || label(grant.id),
    description: foreignText(textOf(grant.description), FOREIGN_TEXT_LIMIT.description),
    sends: grant.feature === "send",
    added: entry.state === "changed" && entry.added.grants.includes(grant.id),
  }));
  const has = (feature: ConnectorFeature) => declared.some((grant) => grant.feature === feature);
  const title = entry.descriptor ? label(textOf(entry.descriptor.title)) : "";
  const pluginName = label(entry.pluginName) || label(entry.pluginId);
  const marketplace = optionalLabel(entry.marketplace && marketplaceNameOf(entry.marketplace));
  const reason = entry.reason
    ? foreignText(entry.reason, FOREIGN_TEXT_LIMIT.description) || null
    : null;

  return {
    // 说明读不懂时没有名称，用插件的名字。
    name: title || pluginName,
    pluginName,
    version: foreignText(entry.version, FOREIGN_TEXT_LIMIT.version),
    author: optionalLabel(entry.author),
    marketplace,
    signature: signatureOf(entry, marketplace),
    reason,
    optionalGrants: declared.some((grant) => !grant.required),
    // 能发消息的排最前，弹窗放不下时也先看到。
    grants: [...grants].sort((a, b) => Number(b.sends) - Number(a.sends)),
    search: documents?.search ? { added: searchAdded } : null,
    documentsReadOnly: documents ? !documents.editing : false,
    checkMinutes: documents ? (entry.descriptor?.syncIntervalMinutes ?? null) : null,
    messages: has("send") ? "send" : has("messages") ? "receive" : "none",
    hosts: entry.hosts.map(host),
    change:
      entry.state === "changed"
        ? {
            author:
              entry.previousAuthor === undefined
                ? null
                : { before: optionalLabel(entry.previousAuthor) },
            grants: entry.added.grants.map(
              (id) => grants.find((grant) => grant.id === id)?.title ?? label(id),
            ),
            hosts: entry.added.hosts.map(host),
            search: searchAdded,
            reason,
          }
        : null,
  };
}
