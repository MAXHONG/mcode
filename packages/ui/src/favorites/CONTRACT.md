# favorites-ui

收藏夹主视图、消息级「收藏 + 导出（.md / .txt）」按钮与对话级「导出整段对话」按钮。

文件职责：

- `FavoritesPage.tsx`：页头、筛选状态、选中项与全部服务调用（唯一写入路径）；
- `FavoritesListPane.tsx` / `FavoriteDetailPane.tsx` / `FavoritesStorageMenu.tsx`：纯展示子组件，通过回调上报操作；
- `useFavoriteIndex.ts`：按 `(sessionId, messageId)` 建键的收藏只读索引（模块级、按服务实例隔离），消息底部按钮据此显示已收藏状态；
- `favoritesFormat.ts`：导出标签本地化、日期与摘要格式化、`Unknown channel` 判定。

不变量：

- 文件保存统一经 `IPlatformService.saveFile`（无时自动回退浏览器 Blob 下载），不直接调用 `window.zcode`；
- 持久化数据唯一所有者为 `services.favoritesService`，UI 仅持有弹窗与筛选局部态；收藏索引只是投影，任何写操作成功后必须 `invalidate()`，不得在 UI 维护第二份可写副本；
- 收藏状态按 `sessionId + messageId` 匹配，不只按 `messageId`；
- 所有服务调用都有错误提示；遇到 `Unknown channel`（手机远控 Host 未暴露收藏频道）时把收藏能力标记为不可用并隐藏入口，导出能力不受影响；
- 删除操作始终展示带「撤销」的提示，支持从 `.trash/` 秒级还原。

布局与交互合同见 `docs/favorites/2026-12-09-favorites-and-export-spec.md` §4。
