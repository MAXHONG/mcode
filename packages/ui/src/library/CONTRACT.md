# library-ui

资料库主视图（文档、问答、口径三个标签，网页版另有文档助手）和新任务输入框的“公司资料”开关。布局遵循 `DESIGN.md`，行为见 `docs/library/2026-12-22-library-spec.md` 第 5 节。

不变量：

- 文档、要点、口径、设置和问答的唯一所有者是 `library-service` 与 `library-answers`；界面只持有搜索条件、草稿和选中项，写入后以服务返回或广播后的重新读取为准；
- 广播只表示“请重新读取”，不从 payload 拼装状态；
- 服务错误用 `libraryErrorCode` 取错误码再本地化，不显示内部错误原文；
- “公司资料”打开时，问题只交给 `library-answers`，不创建 Agent 会话，也不带附件；
- 手机远控没有资料库服务，侧栏入口和开关都不显示；
- 答案里的出处只认 `parseLibraryCitationHref` 能还原的站内锚点；
- `AnswerMarkdown` 给没有出处的回答用（文档助手）：链接只当文字，字面和地址不同时写出地址，图片不加载；
- 在线文档不按产品分支：产品名、来源和是否接过账号只来自 `connectors-ui` 的 `useConnectorsSummary`，查不到名称时用统称，不显示内部编号；带来它的插件卸载了的（`isUninstalled`），来源写明，提示和按钮去插件市场，不去没有它的 设置 › 连接；
- 在线文档的链接由来源决定，只读；本机文件的原文地址才能改；
- 原文链接都从 `useLibraryLinks` 打开：是公司网址就交给 `company-sites-ui`，其余用系统浏览器；
- 文档助手由外层作为 `workbench` 传进来，传了才有这个标签；详情里的“AI 改过什么”由 `renderAiChanges` 画，“AI 阅读”由 `renderRead` 画。这里都不引用 `document-workbench-ui`（它依赖这里）；
- 选模型的弹窗、概况和错误的说法只有一份，文档助手用这里导出的 `LibraryModelDialog`、`useLibraryOverview`、`libraryIssueText`；
- 只差一项授权就能读的，文档旁边和答案下面都直接给授权按钮（`useGrantRequest`），不说成没有权限；已经补上的旧回答不再显示按钮；
- 覆盖说明和出处的在线字段在旧回答里没有，按 0 或未提供处理。
