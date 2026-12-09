# favorites-service

本地收藏夹的持久化与检索服务（唯一状态所有者）。

不变量：

- 默认存储目录位于 `getMcodeDataRootDir()/favorites`（独立于软件安装目录，升级与重装不清空）；
- 写入统一采用 `.tmp` → `rename` 原子落盘，删除统一移入 `.trash/` 支持撤销；
- `setStorageDir` 仅更新目录指针，绝不删除旧目录已有文件。
