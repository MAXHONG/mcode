# private-model

带公司内容、又不属于任何会话的模型请求从这里发出。资料库和收件箱各自创建一个出口，各自决定用户允许哪个模型；本模块不保存设置，也没有默认模型。

不变量：

- `chosen` 在每次请求前重新调用。返回 null 时抛 `model-not-selected`，不发出请求，也不拿对话正在用的模型顶替；
- 只发给用户选的那个模型，或同一厂商下账号切换后的同一个模型；对不上抛 `model-unavailable`；
- `revoke` 之后，发给已收回模型的请求马上结束，正在读授权、还没有发出的也不再发。收回是 `model-not-selected`，换成别的模型是 `model-failed`，调用方可以重试；
- 请求在专用空目录里执行，不带 `workspaceIdentity`，来源取自 `PRIVATE_QUERY_SOURCES`：CLI 据此不写请求诊断记录、不启动 MCP。包里的 CLI 是旧的就认不出新来源，所以打包时用 `scripts/assert-private-query-sources.mjs` 检查，新来源只要加进 `PRIVATE_QUERY_SOURCES`；
- 工具由调用方逐次给出，没有给就没有任何工具；
- 思考档位默认用模型的最低档，`thinking` 为 `middle` 时用中间一档；只有一两档的模型取它有的；
- 失败只给错误码，不附带厂商返回的原文；厂商明说欠费、额度用完的是 `model-no-balance`，重试没有用，由 CLI 按厂商的错误码认出来（`data.balanceExhausted`）；调用方自己取消的原样抛出它的 reason。日志只有用途、错误码和耗时；
- 自己的截止时间早于协议超时，超时不会牵连与其他对话共用的 CLI 进程。

`readModelJson` 从模型输出里取 JSON：容忍思考段、代码围栏、前后说明和常见小错，不猜测缺失的结尾。`quoteData` 给不可信内容加带随机编号的标记，`withRetryNote` 在格式不对时附上原因再问一次，不带回上次的输出；`outputRule` 是“只要 JSON”的统一写法，`estimateTokens` 粗略估算篇幅，宁可偏大。
