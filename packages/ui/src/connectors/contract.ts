/** connectors-ui 对外契约：设置里的“连接”分区，以及其他页面要用的产品名称和账号状态。 */

import type { ConnectorIssue } from "@mcode/shared";

/**
 * 一个能同步文档的产品，以及它正在同步的来源；资料库据此列出筛选项和引导里的下一步。
 * 只用来收消息的账号不算在内。
 */
export interface ConnectorsSummaryProduct {
  id: string;
  name: string;
  /** AI 能修改它的文档；插件带来的连接器还不支持。 */
  editing: boolean;
  /** 这个产品已连接的账号数量，包括已经退出登录、文档还留着的。 */
  accounts: number;
  /** 其中还登录着的数量。 */
  signedIn: number;
  /** 各账号正在同步的知识库、文件夹或文档；id 就是资料库 LibraryListInput.sourceScopeId。 */
  sources: ReadonlyArray<{ id: string; name: string }>;
}

/** 其他页面只需要知道这些：资料库用账号和来源，收件箱只用名称。 */
export interface ConnectorsSummary {
  /** 当前连接没有连接器服务时为 false，例如手机远控；相关入口都不显示。 */
  available: boolean;
  /** 连接器 id 换成产品名称，插件卸载以后也还查得到；不认识的返回 id 本身。 */
  nameOf(connectorId: string): string;
  /** 带来它的插件已经卸载，也没有账号了：设置 › 连接里找不到它，要先去插件市场重新安装。 */
  isUninstalled(connectorId: string): boolean;
  /** 同步文档的账号数量。 */
  accounts: number;
  /** 能同步文档的产品，按界面显示的顺序；还没读到时为空。 */
  products: readonly ConnectorsSummaryProduct[];
}

/**
 * 插件里的连接器走到哪一步，插件详情页据此说明接下来做什么：
 * review 等用户允许；signIn 允许了还没有登录；ready 有账号在用；stopped 现在不能用。
 */
export type PluginConnectorStage = "review" | "signIn" | "ready" | "stopped";

/** 能收消息、已经登录、还没有开启的账号；收件箱据此引导用户开启。 */
export interface MessagesCandidate {
  accountId: string;
  connectorId: string;
  /** 平台没有给出姓名和组织时，写的是什么时候连接的。 */
  accountName: string;
  /** 开启时要申请的授权 id。 */
  grants: string[];
  /** 会收哪些消息，来自授权说明。 */
  description: string;
  /** 用本人名义回复要另外授权；连接器不能发消息时为 null。 */
  reply: {
    grants: string[];
    description: string;
    /** 原来就勾选过，这次也替他勾上。 */
    chosen: boolean;
  } | null;
  /** 开启前要在运行 Mcode 的电脑上准备什么，例如下载官方工具；没有时为 null。 */
  setup: string | null;
  /** 上次没有开成是因为管理员没有放行。关掉登录窗口、重启以后可能就没有了。 */
  blocked: ConnectorIssue | null;
}

/** 资料库里要看的来源；名称在资料库还没读到连接状态时也能显示。 */
export interface ConnectionsLibrarySource {
  connector: string;
  scope: { id: string; name: string };
}

export interface ConnectionsSettingsProps {
  /**
   * 离开设置去资料库；没有打开工作区时去不了，不传。
   * 带上来源时只看它里面需要处理的文档，不带时停在资料库上次的位置。
   */
  onOpenLibrary?: (attention?: ConnectionsLibrarySource) => void;
  /** 离开设置，去收件箱；同样要有打开的工作区。 */
  onOpenInbox?: () => void;
  /** 离开设置，去插件市场；同样要有打开的工作区。 */
  onOpenPluginStore?: () => void;
}

/** 在别的页面里登录或补授权。每次点按钮传一个新的对象，同一个对象只打开一次。 */
export interface ConnectorSignInRequest {
  connectorId: string;
  /** null 表示不知道是哪个账号：只有一个又退出了登录时登录它，否则按第一次连接，直接打开登录。 */
  accountId: string | null;
  /** 要补的授权，原样申请；null 表示重新登录，申请原来勾选过的。 */
  grants: string[] | null;
}

export interface ConnectorSignInProps {
  request: ConnectorSignInRequest | null;
  /** 登录成功时调用一次。用户没等完就关掉弹窗的，登录照常继续，但不再回调。 */
  onSucceeded(result: { accountId: string; missingGrants: string[] }): void;
}
