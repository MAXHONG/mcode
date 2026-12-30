# connector-sdk

给仓库外的开发者写连接器用：辅助库 `@mcode-dev/connector-sdk`（`dist/index.mjs`、`dist/index.d.ts`）和检查命令 `dist/check.mjs`。协议见 `docs/connectors/2026-12-23-connector-plugins-spec.md`，用法见 `docs/connectors/connector-plugin-guide.md`。

## 不变量

- 没有运行时依赖。协议类型和错误码从 `packages/shared` 的源码内联进产物，产物里不出现 `@mcode/shared`。
- 接口和 `packages/services/src/connectors/{driver,messages}.ts` 同一个形状。那边加了能力，这里和协议一起加；`messages.ts` 是照它写的一份，协议里消息的类型是 `unknown`，编译器比不出差别，改动时要人工对照。
- 标准输出只归协议。`defineConnector` 会把 `process.stdout.write` 改到标准错误，依赖里的 `console.log` 也不会弄坏协议。
- `nextCursor` 只在本进程里有效。进程重启后收到旧的 cursor 回应 `interrupted`，由 Mcode 从头再列。
- 列表一时没有新内容时，每 20 秒回一个空页：Mcode 的单次调用上限是 120 秒。
- `$/cancel` 之后立即回应 `interrupted`，不等连接器的代码响应 `signal`；晚到的文件直接删掉。
- 换令牌（`secrets.update`）不受单次调用的取消影响；`shutdown` 时最多等它 1 秒。
- 重定向默认只跟随同一个源；允许跳到别的源时只带 `accept`、`user-agent` 这几个请求头，其余（令牌、Cookie、自定义密钥头）一律去掉。https 不会降到 http。
- 错误只传 `code`、`detail`、`traceId`、`retryAt`。其他异常变成 `internal`，Mcode 显示成“连接器自己出错了”；原文只写到标准错误。
- `manifest.ts` 是 plugin.json 里 `connectors` 一项的类型，取值和范围写在注释里，要和 `check/manifest.ts` 的规则一起改。

## 检查命令

- 启动参数、环境变量、时限和字段上限都照 `packages/services/src/connector-plugins`：那边改了，这里要跟着改，否则会出现“检查通过但装不上”。
- 清单规则在 `check/manifest.ts`，返回内容的规则在 `check/wireShapes.ts`。
- 清单里声明的文档、收消息、搜索（`documents.search`）、实时提醒（`messages.receive: "push"`）没有实现算失败；实现了却没有声明的搜索、提醒、文档和消息能力只提醒，Mcode 不会调用它们。声明了发送的只提示作者自己在 Mcode 里发一条确认。
- 内存上限和 Mcode 一样只限制 JavaScript 的堆；一共 768 MB 的上限（`packages/services/src/connector-plugins/runtime/limits.ts`）这里不量。
- 不打印正文、密码和令牌；会检查它们有没有出现在日志、标准错误和错误信息里。
- 不调用 `messages/send`；`revoke` 要加 `--revoke` 才试，有的平台会连别的设备一起退出。
