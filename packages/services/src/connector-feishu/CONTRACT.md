# connector-feishu

飞书和 Lark 的连接器，只实现 `connectors/driver.ts` 的格式，由 `connectors-service` 调用。目前只有文档，不申请任何消息权限。没有用真实账号验证过，`descriptor.verified` 为 `false`。

不变量：

- 每个人用自己创建的应用，以本人身份读取；应用信息和令牌分成 `app`、`tokens` 两个顶层键。授权失效只清掉 `tokens`，重新登录时继续用原来的应用，只有平台说应用不存在或密钥无效才重新创建；
- 刷新令牌只能用一次：只在 `secrets.update` 里刷新，先看别的进程有没有换过，新令牌落盘之后才使用；断网和平台故障不清凭证；
- 请求只发往所属的飞书或 Lark 域名，按平台公布的频率排队；后台遇到限流会等待，用户正在等的请求直接报 `rate-limited` 和重试时间；
- 平台返回的字段缺失或类型不对时抛 `platform-changed`，不当成空内容；`list` 正常结束就表示列完整了一遍，某个下级文件夹没有权限或刚被删除时跳过它，里面的文档由 `verify` 逐篇核实；
- `remoteId` 是 `<类型>:<token>`，同一篇文档从知识库、云空间、快捷方式或链接进来都一样；版本是元数据接口的编辑时间，列目录和打开正文用同一个接口；
- 所有者禁止复制或下载的文档不读正文。检查权限的接口不可用时继续读；
- 没读出来的都要如实说明：图片、附件、画板、读不到的嵌入表格计入 `unreadParts`，超出上限、数量对不上或开了高级权限的表标为 `truncated`；
- 旧版文档、思维笔记、幻灯片没有读取接口，只登记标题和链接（`unreadable`）；“与我共享”平台不提供完整清单，只能粘贴链接加入；
- 日志只有接口名、错误码和平台追踪号，没有标题、正文、姓名、网址、检索词和令牌。

目录：`index.ts` 装配；`signIn.ts`、`oauthClient.ts`、`userTokens.ts` 登录和令牌；`apiClient.ts`、`apiRequest.ts`、`apiErrors.ts`、`routes.ts` 请求、错误码和限速；`sources.ts`、`listing.ts`、`documentFacts.ts` 来源、目录和元数据；`openDocument.ts` 打开正文，`docx*.ts`、`spreadsheet.ts`、`bitable*.ts` 三种内容。
