# connector-protocol

第三方连接器和 Mcode 之间的协议类型，规则见 `docs/connectors/2026-12-23-connector-plugins-spec.md`。

`contract.ts` 是两个方向的方法全集，按用途分在 `signIn.ts`、`documents.ts`、`messages.ts`，共用的形状在 `wire.ts`；都从 `index.ts` 引入。

不变量：

- 不引用仓库里的其他代码：`packages/connector-sdk` 会把它原样交给外部开发者；
- 版本 1 发布之后只能加可选字段和新方法，不能改已有的含义；要改就升版本；
- 这里只是类型。Mcode 收到的每个值都要另外校验，类型不能当作保证。
