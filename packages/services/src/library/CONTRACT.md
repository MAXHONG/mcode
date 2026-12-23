# library-service

资料库文档、要点、口径、设置和整理队列的唯一所有者，也是资料库唯一的模型出口。

不变量：

- `library.sqlite` 在第一次使用时才创建，路径由 `getMcodeDataRootDir()` 决定，位于 `library/`；
- 没有指定模型时不发出任何模型请求；授权在每次请求前重读，不缓存；
- 默认不保存全文：库里只有卡片、要点、短摘录和口径；上传文件的存放副本是唯一例外；
- 同一篇文档只有持有有效认领的进程能提交整理结果，提交时核对 revision，过期结果丢弃；
- 用户改过的卡片字段和要点不被整理覆盖；
- 日志只记文档 id、数量、耗时和错误码。

交集：`library-answers` 只经 `catalog.ts` 的 `LibraryCatalog` 和 `LibraryModelGateway` 使用资料库，不打开数据库；连接器以后也只调用导入入口。
