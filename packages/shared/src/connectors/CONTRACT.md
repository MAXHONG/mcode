# connectors-shared

连接器的跨包类型，没有任何 Node 或 DOM 依赖。产品规则见 `docs/connectors/2026-12-23-connectors-spec.md`。

不变量：

- 这里的类型都会到达界面，不得包含令牌、应用密钥、设备码、授权码和 PKCE 校验值；
- `ConnectorError` 的 message 只含错误码；补充信息只能是权限名、数字和平台追踪号，不放平台返回的原文；
- 连接器 id、来源 id 和文档 id 对界面是不透明字符串，不解析、不拼接；
- 连接器自带的文字按纯文本显示；
- `capabilities.documents.search` 表示提问时会把检索词发给平台。核心据此、并按 `syncIntervalMinutes`，在说明卡里各加一条；连接器自己的文字不要再写；
- `messages` 是给收发消息预留的，还没有实现，现在都是 `null`；
- 登录成功那一步的 `unverified` 是平台没有说这次登录的是谁，`issue` 是有一项授权没成的原因；两者都由界面用当前语言说明。
