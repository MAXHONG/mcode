import type { FavoriteEntry, FavoriteSourceRef } from "@mcode/shared";

/**
 * favorites-ui 对外契约：消息操作栏收藏/导出按钮、对话整段导出按钮与收藏夹主视图 props。
 */
export interface MessageFavoriteAndExportActionsProps {
  text: string;
  rowId: string;
  source?: FavoriteSourceRef;
  /**
   * 是否渲染「收藏」按钮（默认 true）。手机远控 Host 不暴露收藏频道，调用方传 false；
   * 「导出 .md / .txt」不依赖收藏服务，始终保留。
   */
  favoriteEnabled?: boolean;
}

export interface ConversationExportMenuButtonProps {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  title?: string;
  projectName?: string;
  disabled?: boolean;
}

export interface FavoritesPageProps {
  /** 用户在收藏夹中点击「引用到新任务」时的回调，由外层 Shell 发起带预填内容的新任务。 */
  onUseInNewTask?: (entry: FavoriteEntry) => void;
  /** 是否处于桌面端（支持直接打开本地文件夹与原生目录选择器）。 */
  isDesktop?: boolean;
}
