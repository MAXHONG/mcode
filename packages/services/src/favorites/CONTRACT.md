# favorites-service

本地收藏夹的持久化与检索服务（唯一状态所有者）。

不变量：

- 默认存储目录位于 `getMcodeDataRootDir()/favorites`（独立于软件安装目录，升级与重装不清空）；
- 写入统一采用 `.tmp` → `rename` 原子落盘，删除统一移入 `.trash/` 支持撤销；
- `setStorageDir` 仅更新目录指针，绝不删除旧目录已有文件。
- 同一进程内同一存储目录的 list/save/update/remove/restore 经 `favoritesStore.ts` 的模块级 Promise 链串行执行（多个服务实例共享）；
- `save` 按 `(sessionId, messageId)` 去重，`restore` 遇到同 id 或同来源条目时返回现有条目，`list` 按 id 去重并保留 `updatedAt` 最新的一份；
- 目录索引按文件 `mtimeMs/size/ino` 校验，只重新解析变化的文件，外部编辑器的修改在下一次读取时生效。
