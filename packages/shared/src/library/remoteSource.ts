/** 在线文档的整理方式：自动从最近更新的开始整理，或只登记标题。 */
export type LibraryRemoteReadPolicy = "auto" | "listed";

/** 在线文档的来历。 */
export interface LibraryRemoteInfo {
  /** 连接器 id，例如 dingtalk、feishu；名称由界面向连接器服务查询。 */
  connector: string;
  accountId: string;
  /** 同一篇可能在几个来源里；已停止同步的为空。 */
  locations: Array<{ scopeId: string; scopeName: string; path: string }>;
  /** 上次确认它还在的时间。 */
  seenAt: number;
}
