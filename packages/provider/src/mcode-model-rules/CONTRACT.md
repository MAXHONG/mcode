# mcode-model-rules

Mcode 自有的模型规则数据：上游内置配置没有覆盖的协议映射与型号能力。规格见 `docs/builtin-provider-maintenance/mcode-model-rules.md`。

不变量：

- 只有纯数据和纯函数，不做 IO，不依赖 Provider 的行为类。规则是否生效、排在哪里由 Provider 的合成入口决定。
- 这里是 Mcode 模型规则的唯一来源。服务层和 UI 不得再维护型号表、兜底配置或第二份参数映射。
- 每条规则只写它有依据的字段。没有官方资料或实测依据的上下文、输出上限、思考档位不写，沿用基线。
- 上游内置配置对同一型号有具体规则时以上游为准。已确认缺少协议字段时可用 `modelApiOverrides` 补齐，例如 Gemini 4 的思考摘要和 Claude 的摘要显示。模板和个人规则保留较高优先级。
- 规则内容变化时递增 `revision`。
