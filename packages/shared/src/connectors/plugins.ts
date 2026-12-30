import type { ConnectorDescriptor } from "./contract.js";

/** 插件带来的连接器。规则见 docs/connectors/2026-12-23-connector-plugins-spec.md 第 1 节。 */
export interface ConnectorPluginEntry {
  /** “<插件 id>/<连接器 id>”，和账号的 connectorId 相同。 */
  id: string;
  pluginId: string;
  pluginName: string;
  version: string;
  author: string | null;
  /** 来自哪个市场；本地目录为 null。 */
  marketplace: string | null;
  /** 市场清单带 Mcode 的签名，安装包下载时按清单核对过；没有签名可以核对时不填。 */
  signed?: boolean;
  /** 装好以后内容被改过，和 signed 说的那一份不一样了；没有发现时不填。 */
  modified?: boolean;
  /**
   * pending 从没允许过；changed 允许之后要的更多了，或文件变了；declined 用户选了不允许；
   * disabled 插件停用或已卸载但还有账号；revoked 市场要求停用。只有 allowed 会运行。
   */
  state:
    | "pending"
    | "changed"
    | "declined"
    | "allowed"
    | "disabled"
    | "incompatible"
    | "invalid"
    | "revoked";
  /** disabled 时才看：false 表示插件已经卸载，只是账号还没移除。 */
  installed?: boolean;
  /** 和 ConnectorsOverview.connectors 里的一样，notices 带着核心补充的说明。 */
  descriptor: ConnectorDescriptor | null;
  /** 声明会连接的网址；"*" 表示由用户填写地址。 */
  hosts: string[];
  /**
   * changed 时比上次允许的多了什么；只是文件变了时都没有。search：上次没有允许把检索词发给平台自己的
   * 搜索，现在要（capabilities.documents.search）。
   */
  added: { grants: string[]; hosts: string[]; search?: true };
  /** changed 时作者换了才有：上次允许时的作者，当时没写明为 null。 */
  previousAuthor?: string | null;
  /** 确认的是这一份内容；期间变了就要重新看。 */
  digest: string;
  /**
   * incompatible、invalid、revoked 的说明；changed 时是 added 和 previousAuthor 说不清的原因，
   * 例如市场地址换了、退回了更早的版本。按纯文本显示。
   */
  reason: string | null;
}
