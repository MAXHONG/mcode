/** connectors-ui 对外契约：设置里的“连接”分区，以及其他页面要用的产品名称和账号状态。 */

/** 一个可以连接的产品，以及它正在同步的来源；资料库据此列出筛选项和空状态的产品名。 */
export interface ConnectorsSummaryProduct {
  id: string;
  name: string;
  /** 这个产品已连接的账号数量。 */
  accounts: number;
  /** 各账号正在同步的知识库、文件夹或文档；id 就是资料库 LibraryListInput.sourceScopeId。 */
  sources: ReadonlyArray<{ id: string; name: string }>;
}

/** 其他页面（资料库、收件箱）只需要知道这些。 */
export interface ConnectorsSummary {
  /** 当前连接没有连接器服务时为 false，例如手机远控；相关入口都不显示。 */
  available: boolean;
  /** 连接器 id 换成产品名称；不认识的返回 id 本身。 */
  nameOf(connectorId: string): string;
  /** 已连接的账号数量。 */
  accounts: number;
  /** 可以连接的产品，按界面显示的顺序；还没读到时为空。 */
  products: readonly ConnectorsSummaryProduct[];
}

export interface ConnectionsSettingsProps {
  /** 离开设置，去资料库选择整理模型；没有打开工作区时去不了，不传。 */
  onOpenLibrary?: () => void;
}
