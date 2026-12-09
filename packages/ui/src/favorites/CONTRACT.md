# favorites-ui

收藏夹主视图、消息级「收藏 + 导出（.md / .txt）」按钮与对话级「导出整段对话」按钮。

不变量：

- 文件保存统一经 `IPlatformService.saveFile`（无时自动回退浏览器 Blob 下载），不直接调用 `window.zcode`；
- 持久化数据唯一所有者为 `services.favoritesService`，UI 仅持有弹窗与筛选局部态；
- 删除操作始终展示带「撤销」的提示，支持从 `.trash/` 秒级还原。
