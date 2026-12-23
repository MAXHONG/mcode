# library-answers

用资料库回答问题，并保存问答记录。本模块自己发起模型请求和执行查询，不创建 Agent 会话。

不变量：

- 模型只拿到本模块定义的只读查询工具；没有命令行、写文件、联网、MCP 和技能；
- 问题先落库再发送；每个对话同时只有一轮在进行，进程退出后遗留的进行中状态标为 `interrupted`；
- 出处只由程序生成：编号必须对应本轮工具返回过的来源，否则从答案里删除；
- 给用户看的摘录必须在当前原文里核对过，核对不上标 `verified: false`；
- 没有算进去的文档写进 `coverage`，不能只写在答案文字里；
- 日志不记问题、答案和文档标题。

存储：`<资料库目录>/answers.sqlite`，第一次使用时创建，只有本模块读写。没有指定模型时提问直接失败，不建库。

一轮回答的归属和结束：

```text
ask ─ 写入 running（owner、心跳） ─ 后台查资料循环 ─ 核对出处 ─ done
                 │                      │
                 │                      ├─ 出错、超过 12 分钟 ─ failed
                 ├─ cancelTurn ─ cancelled      ├─ 进程正常退出 ─ failed / interrupted
                 └─ removeConversation ─ 删除   └─ 心跳停止 2 分钟，由任一进程标为 interrupted
```

- 所有结束状态都用“仍为 running”作条件写入，只有第一个生效；其余的不写库也不广播；
- 别的进程取消、删除一轮后，正在回答的进程在下一次心跳（20 秒内）停止。

阅读入口：`answerService.ts`（提问、取消、归属）→ `answerLoop.ts`（查资料循环）→ `answerTools.ts`（工具执行）；来源编号在 `sourceRegistry.ts`，答案里的出处在 `citations.ts` 和 `citationCheck.ts`。
