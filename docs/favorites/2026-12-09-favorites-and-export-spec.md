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
- `save(input: CreateFavoriteInput): Promise<FavoriteEntry>`：新增或更新收藏（若传入 `source.messageId` 且已存在同一 `(source.sessionId, source.messageId)` 的条目则原地更新而非重复创建；只按 `messageId` 不看 `sessionId` 会把不同会话的同 ID 消息误合并）。
- `update(input: UpdateFavoriteInput): Promise<FavoriteEntry>`：编辑标题、正文、标签、备注、置顶状态。
- `remove(id: string): Promise<{ removed: boolean; trashedId?: string }>`：软删除移入 `.trash/`。
- `restore(id: string): Promise<FavoriteEntry | null>`：从 `.trash/` 还原条目；若存储目录中已存在同 `id` 或同 `(sessionId, messageId)` 的条目（例如删除后又重新收藏了同一条消息），跳过还原并返回现有条目，回收站文件保持不动。
- `getStorageInfo(): Promise<FavoritesStorageInfo>`：返回当前目录与默认目录。
- `setStorageDir(dir: string | null): Promise<FavoritesStorageInfo>`：切换自定义目录（传 `null` 恢复默认目录；仅切换目录，不删除旧目录已有文件）。

## 服务层：并发写入、去重与索引缓存（2026-12-10）

> 只描述 `packages/services/src/favorites` 与 `packages/shared/src/favorites` 的服务层规则；UI 规则见其它小节。

1. **按目录串行**：同一进程内，同一存储目录（`resolve(storageDir)`）的 `list / save / update / remove / restore` 进入同一条 Promise 链串行执行。队列与索引为模块级状态，Desktop Host 与远程工作区服务集合各自创建的服务实例共享同一份；跨进程（例如桌面与 Linux Web 同时指向同一目录）不加文件锁，由下面的读取去重兜底。
2. **去重键**：
   - `save` 的同来源判定键为 `(source.sessionId ?? "", source.messageId)`；
   - `restore` 发现目录中已有同 `id` 或同来源键的条目时返回现有条目，不再移动回收站文件；
   - `list` 读取时按 `id` 去重（例如用户手动复制了 `.md` 文件），保留 `updatedAt` 最新的一份（相同则按文件名字典序取第一份），被隐藏的文件记录 `warn` 日志；
   - `update(id)` 写入去重后保留的那份文件；`remove(id)` 把同 `id` 的所有文件一起移入 `.trash/`（避免删除后旧副本重新冒出来）；`restore(id)` 从回收站中取同 `id` 里 `updatedAt` 最新的一份。
   - 新建或还原时若目标文件名已存在，改用追加短随机后缀的文件名，`rename` 不得覆盖已有文件。
3. **索引缓存**：每个目录维护 `fileName → { mtimeMs, size, entry }` 内存索引。每次操作仍会 `readdir` 并逐个 `stat`，只有 `mtimeMs` 或 `size` 变化的文件才重新读取解析；本服务自己的写入在写完后直接回填索引。用户在 Obsidian 等外部编辑器中修改、新增或删除文件后，下一次 `list` 能读到新内容；`update` 也基于 `stat` 校验过的最新内容合并，不会用旧缓存覆盖外部编辑。
4. **Frontmatter 往返一致**：序列化时把 U+2028 / U+2029 转义为 `\u2028` / `\u2029`（JSON / YAML 双引号字符串都支持这种转义）；解析时键值与列表项正则使用 `[\s\S]`，兼容旧文件里未转义的这两个字符。标题、备注等字段含这两个字符时，写入再读回必须与原值一致。
5. **验收**（服务层）：并行 `save` 同一 `(sessionId, messageId)` 只产生 1 个文件；删除 → 重新收藏 → 撤销后仍只有 1 条，且返回重新收藏的那条；复制 `.md` 文件后 `list` 不出现重复 `id`，`update` / `remove` 的命中结果确定；外部修改文件后 `list` 返回新内容；含 U+2028 / U+2029 的标题与备注往返一致。App 业务单测已退役，这些场景用一次性运行时脚本验证（不入库）。

---

## 4. v4.2.1 收藏夹页面布局与交互规范

> 背景（用户反馈，桌面暗色、窗口约 1100px）：顶栏搜索框固定 `w-56` 导致 placeholder 被截断；「仅看置顶 / 批量导出 / 打开目录 / 更改目录」与存储路径挤在顶栏和标签栏，路径被截断；详情操作栏的置顶 / 编辑 / 删除是无提示的纯图标按钮；标签被包在单独的带边框空框里。本节定义重新设计后的唯一布局合同，规则遵守 `DESIGN.md`。

### 4.1 页面外壳

- 桌面端与「插件市场」「自动化」一致，由 `WorkspaceShellLayout` 用 `AutomationsMainBreadcrumbFrame` 包裹：顶部 `h-12` 拖拽区可拖动窗口，侧栏收起时复用 `resolveTopOverlayLeadingPaddingClass` 的左侧留白，避免左上角浮层压住内容；Windows/Linux 自绘窗控与帮助入口照常显示。
- Web / 手机 Web 不渲染拖拽区；手机远控（`web-remote-replayable`）不显示收藏夹入口与主视图（保持既有行为）。
- 页面根节点 `data-testid="favorites-page"`，是名为 `favorites` 的容器（`@container/favorites`）；单双栏切换按**容器宽度**（`@3xl` = 48rem）而不是视口宽度，侧栏展开 / 收起时都能得到正确布局。

### 4.2 页头（单行）

- 左：`BookmarkIcon` + `h1`「收藏夹」（`text-ui-lg font-semibold`）+ 计数标签（`bg-tag rounded-md text-ui-xs tabular-nums`，显示当前列表条数）+ 弱化副标题「收藏的回答以 Markdown 文件保存在本地」（`text-ui-sm text-foreground-subtle`，容器 < `@2xl` 时隐藏）。
- 右：只保留两个入口：
  1. 「批量导出」`outline` `size="lg"` 下拉（Markdown / 纯文本），列表为空时禁用；`data-testid="favorites-export-bundle"`。按当前筛选结果合并导出。
  2. 「存储位置」`ghost` `icon-lg` 图标按钮（`FolderCogIcon`，带 `ControlHintTooltip` 与 `aria-label`），`data-testid="favorites-storage-menu"`。点开下拉菜单：首行显示「默认 / 自定义存储目录」与**完整路径**（`font-mono text-ui-xs`，`break-all` 换行、可选中）；菜单项「打开目录」（仅桌面）、「复制路径」、「更改目录…」、「恢复默认目录」（仅自定义目录时）。
- 存储路径不再出现在标签栏或页面其它位置。

### 4.3 列表栏（搜索 + 筛选 + 列表自包含）

- 宽容器下固定 `w-80` 左栏、右侧 `border-r`；窄容器下全宽。
- 顶部一行：全宽搜索框（复用 `SettingsSearchInput`，`h-8 rounded-lg`，placeholder 完整可见，清除按钮 `aria-label` 走 `settings.search.clear`）`data-testid="favorites-search"`；右侧紧挨「仅看置顶」切换（`PinIcon`，`icon-lg`，开启时 `secondary`、关闭时 `ghost`，`aria-pressed`，提示文案在「仅看置顶」/「显示全部」间切换）`data-testid="favorites-pinned-toggle"`。
- 其下：标签筛选 chips 单行横向滚动不换行（`overflow-x-auto scrollbar-hide`），首个为「全部」；chip `h-6 rounded-md text-ui-xs`，显示计数，选中态 `bg-primary/15 text-primary`，`aria-pressed`；`data-testid="favorites-tag-filter"`（`data-tag` 为标签名，「全部」为空串）。多选标签按「同时包含」过滤（服务端既有语义）。
- 列表项 `data-testid="favorites-list-item"`：`rounded-lg p-3`；标题 `text-ui-sm font-medium line-clamp-2`，置顶显示小图钉；摘要（优先备注，否则正文纯文本）`text-ui-xs line-clamp-2`；标签最多 3 个 + 「+N」；底行「项目名 · 相对时间」`text-ui-xs text-foreground-subtlest`（悬停显示完整时间）。选中态 `bg-selected border-border`，`aria-current="true"`。
- 筛选无结果：列表区显示「没有匹配的收藏」+「清除筛选」按钮（一次清空搜索词、标签与仅看置顶）。
- 完全没有收藏（且无筛选）时整页显示既有空态说明。
- 搜索请求带递增序号，过期响应直接丢弃，避免快速输入时旧结果覆盖新结果。

### 4.4 详情栏

- `data-testid="favorites-detail"`。头部：标题 `h2 text-ui-lg font-semibold line-clamp-2`（悬停 `title` 显示全文）；其下 meta 行（`text-ui-xs text-foreground-subtlest`，可换行）：项目（`FolderIcon`）· 会话标题（截断）· 更新时间；标签作为内联 chips（`bg-tag rounded-md text-ui-xs`）直接放在 meta 下方，**不再包裹带边框的容器**。
- 操作栏（标题下方单独一行，`flex-wrap gap-2`，窄宽度换行而不压缩按钮文字）：
  - 主按钮「引用到新任务」（`default` `lg`）`favorites-action-use`；
  - 「复制」（`outline` `lg`，成功后 1.8 秒显示对勾与「已复制」）`favorites-action-copy`；
  - 「导出 ▾」（`outline` `lg` 下拉 md / txt）`favorites-action-export`；
  - 右对齐图标组（`ghost` `icon-md` + `size-4` 图标），**每个都有 `ControlHintTooltip` 与 `aria-label`**：置顶 / 取消置顶（`aria-pressed`，已置顶时图标 `text-primary`，提示「取消置顶」）`favorites-action-pin`；编辑 `favorites-action-edit`；删除（`hover:text-destructive`，删除后保留 5 秒「撤销」）`favorites-action-delete`。
- 备注：有备注时在正文上方以引用样式展示（`border-l-2 pl-3 text-ui-sm text-foreground-subtle`），前缀小标题「备注」。
- 正文：`MessageResponse` 放在 `max-w-3xl` 可读宽度内，`px-6 py-5`（窄容器 `px-4`），滚动区独立滚动。
- 宽容器未选中条目时右栏居中显示「选择左侧的收藏查看详情」。宽容器加载后默认选中第一条。
- 窄容器：默认显示列表；点击条目进入详情，左上角返回按钮（`aria-label` 与提示「返回」）回到列表。返回只关闭详情，不清空选中。
- 内联编辑：隐藏操作栏，正文区显示表单（标题 / 标签（逗号分隔）/ 备注 / 正文，字段间 `gap-4`，输入框不套卡片），底部右对齐「取消 / 保存」。

### 4.5 收藏索引与已收藏状态（消息底部按钮）

- 收藏数据唯一所有者仍是 `services.favoritesService`；UI 侧新增**派生只读索引** `useFavoriteIndex`（`packages/ui/src/favorites/useFavoriteIndex.ts`，模块级、按服务实例隔离的外部 store）。按 `(sessionId, messageId)` 建键，**不只按 messageId 匹配**。
- 时序：

```text
首个消息按钮挂载 ─ ensureLoaded() ─▶ list()（并发请求去重，只发一次）─▶ 索引 ready ─▶ 所有按钮按键投影「已收藏」
收藏 / 编辑 / 删除 / 撤销（消息按钮或收藏夹页）─ 服务调用成功 ─▶ invalidate() ─▶ 重新 list()
            （刷新进行中再次失效 → 当前请求结束后补一次，保证不丢最后一次变更）
打开收藏弹窗 ─▶ 先 await refresh() 拿最新条目与标签 ─▶ 再打开弹窗
```

- 页面刷新、虚拟列表重新挂载后，按钮直接从索引读取状态；在收藏夹页删除 / 撤销后，消息按钮同步变化。
- 保存弹窗只在「打开」或「目标条目变化」时初始化表单，索引刷新或父组件重渲染不会覆盖正在编辑的输入。

### 4.6 错误处理与手机远控

- 收藏夹页与保存弹窗的所有服务调用（加载、保存、编辑、置顶、删除、撤销、切换 / 恢复目录、打开目录、复制）都有 `catch` + i18n 提示；不再产生未处理的 Promise 拒绝。
- 手机远控 Host 白名单不包含收藏频道（`windowHostAttachmentRpcPolicy.ts`，本次不修改）。因此：
  - 会话行在 `compactForRemoteControl`（即 `isWebRemoteControlShell`）时**不渲染收藏按钮**，也不发起收藏服务请求；「导出 .md / .txt」不依赖收藏服务，保留。
  - 兜底：任一收藏服务调用返回 `Unknown channel`（频道未注册超时）时，索引标记为 `unavailable`，收藏按钮隐藏，提示「当前环境暂不支持本地收藏夹」。

### 4.7 导出文本本地化

- `formatSingleAnswerExport` / `formatConversationExport` / `formatFavoritesBundleExport` / `markdownToPlainText` 新增可选 `labels`（`FavoriteExportLabels`），UI 按当前界面语言传入「导出时间 / 来源项目 / 来源会话 / 模型 / 标签 / 备注 / 项目 / 用户 / 助手 / 条目数 / 图片」等标签与默认标题；不传时输出与旧版完全一致（中文），保持向后兼容。

### 4.8 规范约束

- 不使用任意值尺寸（`text-[11px]`、`max-w-[320px]`、`w-56` 等）与裸 `rounded`；按钮直接使用 `size` 变体，不用 `className="h-8"` 覆盖。
- 所有可见文案走 i18n（`zh-CN` / `en-US`；其它语言缺 key 时由 `localeMessages.ts` 回退 `en-US`）。

### 4.9 验收场景

1. 桌面暗色、窗口约 1100px（侧栏展开）：双栏布局；搜索框 placeholder 完整可见；页头只有标题、计数、副标题、批量导出与存储位置；顶部 48px 区域可拖动窗口。
2. 侧栏收起：左上角浮层不遮挡内容。
3. 悬停详情操作栏的置顶 / 编辑 / 删除与「存储位置」「仅看置顶」，均出现提示文字；已置顶条目的图钉提示「取消置顶」。
4. 详情区标签直接以内联 chips 显示在 meta 下方，没有空边框容器；有备注时以引用样式显示。
5. 存储位置菜单显示完整路径（可换行），桌面可「打开目录」，自定义目录时可「恢复默认目录」；Web 端「更改目录…」打开输入弹窗。
6. 输入搜索词 / 选择标签 / 仅看置顶后无结果：显示「没有匹配的收藏」，点「清除筛选」恢复全部。
7. 手机 390px：默认显示列表；点条目进入详情，返回按钮回到列表；操作栏换行不截断文字。
8. 在桌面和手机 Web 分别验证两个撤销入口。打开一条已收藏的回复，刷新后书签应保持「已收藏」。在收藏夹详情点击「删除」，确认该条从列表消失，提示中有可点击的「撤销」按钮。5 秒内点击「撤销」，确认列表中恢复同一条收藏，回到对话后书签为「已收藏」。再从该回复的书签弹窗点击「取消收藏」，确认书签变为未收藏，点击提示中的「撤销」后恢复。刷新确认只有一份收藏，同消息 ID 的其他会话不受影响。仅显示含「撤销」字样的提示文本不算通过。
9. 手机远控：回复底部不显示收藏按钮，导出按钮可用。
10. 英文界面导出的 `.md` / `.txt` 元信息标签为英文；中文界面输出与旧版一致。
