# connectors-shared

连接器的跨包类型，没有任何 Node 或 DOM 依赖。产品规则见 `docs/connectors/2026-12-23-connectors-spec.md`。

不变量：

- 这里的类型都会到达界面，不得包含令牌、应用密钥、设备码、授权码和 PKCE 校验值；
- `ConnectorError` 的 message 只含错误码；补充信息只能是权限名、数字和平台追踪号，不放平台返回的原文；
- 连接器 id、来源 id 和文档 id 对界面是不透明字符串，不解析、不拼接；
- 连接器自带的文字按纯文本显示，包括登录时要用户确认的说明；
- `capabilities.documents.search` 表示提问时会把检索词发给平台。核心据此、并按 `syncIntervalMinutes`，在说明卡里各加一条；连接器自己的文字不要再写；
- `edit`、`comments` 是后加的两类功能：老账号的 `grants` 里没有它们，等于没有勾选过，读取和同步照旧；`capabilities.documents.editing` 没有写的连接器只能读，不能当成能改；
- `required` 只表示用到它那一类功能（`feature`）时必须有，不是整个连接器必须有；
- 标了 `initial` 的授权是第一次连接默认申请的几项；一项都没有标时，由用户自己勾选，登录后也不自动选来源；
- `ConnectorLogin.connected` 表示已经有授权存下来、账号已经能用，这时关掉登录只是不做剩下的几项。浏览器步骤的 `continued` 表示系统浏览器已经自己到了这一页，不用再打开；
- 登录成功那一步的 `sources` 只在自动选过来源时才有：`left` 是列到了、没有选的个数，`more` 表示没有列完，没选的比 `left` 还多，`issue` 是没列完或没加成的原因；
- `ConnectorSourceCandidate.sourceId` 是这个账号已经在同步它时的来源 id，取消同步用它；
- `ConnectorLogin.accountId` 是给哪个账号重新登录或补授权，第一次连接始终是 `null`；连上的是哪个看成功那一步的 `accountId`；
- `ConnectorAccount.messages` 只有收取的状态，和文档同步的 `issue` 分开；会话和内容在收件箱。申请了、管理员没有放行的，原因也在这里的 `issue`；
- 登录成功那一步的 `unverified` 是平台没有说登录的是谁、核对不了是不是同一个人，`issue` 是有一项授权没成的原因；两者都由界面用当前语言说明。
