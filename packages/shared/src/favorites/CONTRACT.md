# favorites-shared

收藏夹与导出功能的跨包共享契约与纯规则层（无任何 Node/DOM IO 依赖）。

不变量：

- `serializeFavoriteMarkdown` 与 `parseFavoriteMarkdown` 使用标准 YAML Frontmatter，保证外部编辑器（Obsidian / VS Code）直接可读，且兼容手动放入目录的普通 `.md` 文件；
- `normalizeFavoriteTags` 统一去除 `#` 前缀与重复标签；
- `buildSafeExportFileName` 过滤各操作系统非法文件名字符。
