# 收藏夹与答案导出 Spec（Favorites & Export）

> 日期：2026-12-09  
> 目标：为 Mcode（Desktop & Linux Web）提供轻量化、开放格式的本地「收藏夹」与「单条回复 / 整段对话导出（`.md` / `.txt`）」能力。

---

## 1. 产品规则与核心不变量

1. **命名与定位**：
   - 左侧主导航新增 **「收藏夹」（`Favorites`）**，与「自动化」「插件市场」并列；手机远控模式隐藏该入口。
2. **存储开放且升级/重装不丢失**：
   - 每条收藏独立落盘为一份标准 **Markdown 文件（`.md`）+ YAML Frontmatter 元数据**，可用 VS Code、Obsidian 或任意编辑器直接打开。
   - 默认存储目录为 **`<dataBaseDir>/favorites/`（默认 `~/.mcode/favorites/`）**，完全独立于程序安装目录，软件自动更新、卸载重装绝不清空。
   - 支持用户自定义存储目录（配置存于 `<dataBaseDir>/favorites-config.json`），可直接指向 iCloud / OneDrive / Obsidian Vault 等目录。
   - 写入采用 **原子写入（写 `.tmp` → `rename`）**，删除采用 **软删除移入 `.trash/` 子目录**，支持 5 秒撤销恢复与防误删。
3. **来源轻量解耦**：
   - 收藏保存的是当前回复的独立静态快照，记录 `projectName`、`workspacePath`、`sessionId`、`sessionTitle`、`messageId`、`model`、`createdAt`、`updatedAt`、`tags`、`note`、`pinned`。
   - 原会话压缩、归档或删除不影响收藏内容。
4. **导出格式与跨平台兼容**：
   - 支持 **Markdown (`.md`)** 与 **纯文本 (`.txt`)** 两种格式。
   - 跨平台统一走 `platform.saveFile({ data, suggestedName })`：桌面端弹出系统原生保存框，Linux Web 版自动触发浏览器文件下载。
   - 覆盖三个导出入口：
     1. **单条回复底部操作栏**：「导出」下拉按钮（`.md` / `.txt`）；
     2. **对话顶部操作栏**：「导出对话」按钮/菜单（导出整段对话为 `.md` / `.txt`）；
     3. **收藏夹视图**：支持单条导出及按当前筛选/标签批量合并导出为 `.md` / `.txt`。

---

## 2. 状态所有权与架构边界

```text
UI 层 (packages/ui/src/favorites, ConversationRowView, WorkspaceShellLayout)
  ├─ 仅持有展示态、搜索/标签过滤草稿与编辑弹窗局部态
  ├─ 通过 useServices().favoritesService 调用后端 RPC
  └─ 通过 usePlatform().saveFile / openPath / selectDirectory 执行文件导出与目录操作
        │  RPC Channel: "favorites"
        ▼
服务层 (packages/services/src/favorites — 唯一持久化与索引所有者)
  ├─ FavoritesService (Node 端，Desktop Host 与 Linux Web Server 共用)
  ├─ 管理 <storageDir>/*.md 原子读写、.trash/ 软删除与还原、标签统计与全文搜索
  └─ 管理 <dataBaseDir>/favorites-config.json（自定义目录配置）
        │
        ▼
共享纯规则层 (packages/shared/src/favorites)
  └─ 类型契约、YAML Frontmatter 序列化/反序列化、Markdown→TXT 转换、单条/整段/批量导出格式化
```

---

## 3. 核心接口契约（`IFavoritesService`）

- `list(input?: ListFavoritesInput): Promise<ListFavoritesResult>`：返回 `{ items, allTags, storageDir, defaultStorageDir, isCustomDir }`，按 `pinned` 优先、`updatedAt` 倒序排列。
- `save(input: CreateFavoriteInput): Promise<FavoriteEntry>`：新增或更新收藏（若传入 `source.messageId` 且已存在同来源条目则更新而非重复创建）。
- `update(input: UpdateFavoriteInput): Promise<FavoriteEntry>`：编辑标题、正文、标签、备注、置顶状态。
- `remove(id: string): Promise<{ removed: boolean; trashedId?: string }>`：软删除移入 `.trash/`。
- `restore(id: string): Promise<FavoriteEntry | null>`：从 `.trash/` 还原条目。
- `getStorageInfo(): Promise<FavoritesStorageInfo>`：返回当前目录与默认目录。
- `setStorageDir(dir: string | null): Promise<FavoritesStorageInfo>`：切换自定义目录（传 `null` 恢复默认目录；仅切换目录，不删除旧目录已有文件）。
