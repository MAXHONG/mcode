/**
 * favorites-shared 对外契约：收藏夹条目、来源元数据、存储状态与导出格式类型定义。
 */

export type ExportFormat = "md" | "txt";

export interface FavoriteSourceRef {
  projectName?: string;
  workspacePath?: string;
  sessionId?: string;
  sessionTitle?: string;
  messageId?: string;
  model?: string;
}

export interface FavoriteEntry {
  id: string;
  title: string;
  content: string;
  tags: string[];
  note?: string;
  pinned: boolean;
  source?: FavoriteSourceRef;
  createdAt: number;
  updatedAt: number;
  /** 本地 .md 文件绝对路径（只读元信息，方便用户定位或用外部编辑器打开）。 */
  filePath?: string;
}

export interface CreateFavoriteInput {
  title?: string;
  content: string;
  tags?: string[];
  note?: string;
  pinned?: boolean;
  source?: FavoriteSourceRef;
}

export interface UpdateFavoriteInput {
  id: string;
  title?: string;
  content?: string;
  tags?: string[];
  note?: string;
  pinned?: boolean;
}

export interface ListFavoritesInput {
  query?: string;
  tags?: string[];
  pinnedOnly?: boolean;
}

export interface FavoriteTagStat {
  tag: string;
  count: number;
}

export interface FavoritesStorageInfo {
  storageDir: string;
  defaultStorageDir: string;
  isCustomDir: boolean;
}

export interface ListFavoritesResult extends FavoritesStorageInfo {
  items: FavoriteEntry[];
  allTags: FavoriteTagStat[];
}

export interface ConversationExportTurn {
  role: "user" | "assistant";
  content: string;
  createdAt?: number;
}

/**
 * 导出文本里的元信息标签与默认标题。全部可选：未提供的字段沿用旧版中文默认值，
 * 保证不传 labels 的调用方（含 CLI / 服务端）输出与 v4.2.0 完全一致。
 */
export interface FavoriteExportLabels {
  exportedAt?: string;
  sourceProject?: string;
  sourceSession?: string;
  model?: string;
  tags?: string;
  note?: string;
  project?: string;
  user?: string;
  assistant?: string;
  entryCount?: string;
  image?: string;
  untitled?: string;
  conversationTitle?: string;
  bundleTitle?: string;
  /** Markdown 元信息「标签：值」之间的分隔符；中文默认全角冒号，英文传入 ": "。 */
  markdownColon?: string;
}
