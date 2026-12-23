# inbox-shared

收件箱的跨包类型与纯规则层，没有任何 Node 或 DOM 依赖。产品规则见 `docs/inbox/2026-12-23-inbox-spec.md`。

不变量：

- `InboxError` 的 message 只含错误码，跨 RPC 后由 `inboxErrorCode` 还原；正文、人名、会话名不进错误和日志；
- `InboxIssue.code` 为 `connector` 时，原因在 `connector` 里，界面用连接器的文案，不另写一份；
- `InboxSendInput` 是用户在确认框里看到的内容，服务端逐项核对，任何一项变了都不发送；
- `InboxSend.status` 为 `unknown` 时不知道有没有发出，任何代码都不能自动重发；
- `InboxItemSummary.summary`、`todos` 是 AI 写的，`preview` 是原话；没有指定模型时只有原话；
- 连接器 id 不透明，名称由界面向连接器服务查询，这里不列举产品。
