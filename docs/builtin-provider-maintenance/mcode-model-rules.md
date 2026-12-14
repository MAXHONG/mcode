# Mcode 自有模型规则层与 Google Gemini 协议

状态：已实现（v4.0.8）。真实端点验证范围见文末，未验证项不得写成已支持。

## 背景与已确认根因

v4.0.1 / v4.0.3 / v4.0.7 在服务层（`providerFacadeServices.ts`）外挂了一份"推断配置"和一份兜底配置，并新增了 `google-generative-ai` 协议。2026-12-07 用本机实际生效的内置规则（上游下发 revision 52）与真实解析器复现，确认：

| 现象 | 根因 | 证据 |
| --- | --- | --- |
| 添加模型保存时报 5 条 Schema 错误 | 外挂配置的字段形状没有对照 `manualModelConfigSchema`：缺 3 个能力开关、多出 `supportsText` / `supportsAudio`、缺 `reasoningLevel.map` | 复现脚本对同一对象调用 `manualProviderModelConfigRuleSchema.parse`，错误与用户报告逐条一致 |
| Gemini 协议下任何模型都不可执行 | 内置 `modelApiRules` 只有 `anthropic-messages`、`openai-chat-completions`、`openai-responses` 三种 `apiTypeMatch`，没有 `google-generative-ai`，解析结果缺 `optionSpecs.maxOutputTokens.map` | `validateComplete` 返回 `required-field-missing` |
| "自动识别最新模型"在三种旧协议下不生效 | 内置第一条规则 `modelMatch: ".*"` 给出完整默认值，外挂推断的进入条件（解析结果不完整）永远不成立 | `hy-latest`、`qwen-max-latest`、任意未知 ID 均解析为 100 万上下文、不支持图片、12.8 万输出 |
| 发现列表全部显示"已匹配"，添加时的能力实测从未执行 | 同上：`matchedBuiltinRule` 只判断"解析完整"，恒为真 | 同上 |
| 只改随包 `mcode-builtin.json` 无效 | 运行时取随包与已下载内置配置中 revision 较高者整份使用（`mcode-builtin-provider-config-source.ts`），本机生效的是上游 CDN 下发的 revision 52，随包为 44 | `~/.mcode/v2/runtime/provider/.../mcode-builtin.json` |

## 规则

### 1. 单一来源与所有者

Mcode 自有的模型规则只存在于 `packages/provider/src/mcode-model-rules/`（受管模块，纯数据与纯函数）。服务层、UI 不再持有任何模型配置表或兜底配置。`ModelConfigRules` 仍是模型配置的唯一解析者。

### 2. 合成顺序

```text
上游内置 catch-all 基线（modelMatch == ".*"）
  → Mcode 自有规则（同类型内紧跟在全部 catch-all 基线之后）
  → 上游内置的具体规则（型号、协议、站点、模板、内置精确规则）
  → Mcode 协议缺陷补丁（modelApiOverrides，仅用于修复上游具体规则中缺失的必需字段，仍低于站点/模板/个人规则）
  → 个人规则（智能稀疏覆盖 / 手动完整配置）
```

- 合成发生在内置层快照生成处（`snapshotFromRelease`），随包与已下载两种来源一致；回归工具读取内置文件时使用同一函数。合成结果不写回内置配置文件。
- 上游对某个型号有具体规则时以上游为准；Mcode 规则只补上游没有覆盖的型号与协议。上游整份替换内置配置不会移除 Mcode 规则。
- 内置层快照的 revision 追加 Mcode 规则版本号，规则变化时派生快照随之失效。

### 3. Google Gemini 协议的请求参数映射

v4.3.0 修复 Gemini 4 Carbon、Neon、Hydrogen、Argon 在上游具体规则覆盖思考映射后不再请求摘要的问题。`modelApiOverrides` 只补这四个系列的 Google generateContent 映射。保持上游档位、模板及个人覆盖的优先级，Interactions 和其他协议保持原样。

仅对 `apiTypeMatch: google-generative-ai` 生效，不改变其余三种协议的请求体。

| 选项 | 映射 |
| --- | --- |
| `maxOutputTokens` | `{"generationConfig": {"maxOutputTokens": maxOutputTokens}}` |
| `reasoningLevel`（Gemini 3 及以上） | `{"generationConfig": {"thinkingConfig": {"thinkingLevel": reasoningLevel, "includeThoughts": true}}}` |
| `reasoningLevel`（Gemini 2.5） | `reasoningLevel == "disabled" ? {} : {"generationConfig": {"thinkingConfig": {"includeThoughts": true}}}` |
| `reasoningLevel`（其余 Gemini 2.0 及未知型号） | `{}`，沿用基线的 `disabled` / `enabled` 两档，不向上游发送思考参数 |

### 3.1 Anthropic Claude adaptive thinking 思考摘要

Anthropic 从 Claude Opus 4.7 / 5 / 5.5 等支持 adaptive thinking 的型号起默认将 `thinking.display` 设为 `"omitted"`（省略思考文本）。对 `apiTypeMatch: anthropic-messages` 下的 Claude 4.6+ / 5.x（`claude-opus-4.6+`/`5+`、`claude-sonnet-4.6+`/`5+`、`claude-fable-5+`、`claude-mythos-5+`），显式发送：

`{"thinking": {"type": "adaptive", "display": "summarized"}, "output_config": {"effort": ...}}`

该规则限定仅匹配上述 Claude 型号，不影响 GLM / DeepSeek / MiniMax / Kimi 等第三方 Anthropic 兼容协议模型。

档位取自 Google 官方 [Thinking 文档](https://ai.google.dev/gemini-api/docs/thinking)（2026-12-07 读取）：`gemini-4-neon` / `gemini-4-hydrogen` 为 low、medium、high、xhigh；`gemini-4-carbon` / `gemini-4-argon` / `gemini-3.8-flash` / `gemini-3.1-pro` 为 low、medium、high；`gemini-3.6-flash` / `gemini-3.5-flash-lite` / `gemini-3.1-flash-lite` / `gemini-3-flash` 为 minimal、low、medium、high。未列出的 Gemini 3 及以上型号只给 low、high。

该档位表是官方针对 Interactions API 的 `thinking_level` 给出的；本协议走 `generateContent`，由 `@ai-sdk/google` 以 `thinkingConfig.thinkingLevel` 发送。Gemini 2.x 在 `generateContent` 上是否接受 `thinkingLevel` 没有依据，因此不映射。档位只随 Google 协议规则下发，Gemini 型号经其他协议接入时档位不变。

### 4. 型号能力规则

与协议无关，只声明属性与输出上限：

- `gemini-<数字>` 系列：上下文 1,048,576；输入支持图片、视频、PDF；同步输出上限 65,536（[模型目录](https://ai.google.dev/gemini-api/docs/models)、[3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash)、[4 Neon](https://ai.google.dev/gemini-api/docs/models/gemini-4-neon) 模型卡）。官方同时列出音频输入，产品尚无音频附件入口，不声明。百万长输出属于另一种执行方式，不写入上限。普通对话的输出预算直接取该上限，沿用基线的 128,000 会超过官方同步输出上限。
- 结构化输出、原生联网搜索、对话中系统消息保持基线的 `false`：官方支持前两项，但本适配器尚未验证对应路径；`@ai-sdk/google` 只接受位于对话开头的 system 消息。
- `hy-latest`、`hy-flash-latest`、`qwen-max-latest`、`qwen-max-flash-latest`：按产品负责人说明声明支持图片输入。上下文、输出上限没有官方依据，保持基线值，以添加时的实测为准。

### 5. 模型发现与添加

- "已匹配"的含义改为：存在 `modelMatch` 不是 catch-all 的规则命中该型号。
- 发现结果只携带合法的稀疏覆盖（网关 `/models` 返回的上下文、输出上限、是否支持图片），按智能配置保存，由规则层补齐其余字段。不再生成手动完整配置。
- 未命中具体规则的型号，添加时执行一次图片输入实测，结果写入稀疏覆盖。实测不推断思考档位。

### 6. 适配器

- 流式首帧识别增加 Gemini 帧格式（`candidates[].content.parts[]`）。
- 业务错误归类保留 `google` 协议类型。
- 业务错误体解析兼容中转包装 `{"detail": {"error": {...}}}`。

## 不在本次范围

- Google 原生联网搜索：规则声明 `supportsNativeWebSearch: false`，不会进入该路径。
- 内置 Provider 模板中新增 Google 直连模板。

## 验收

| 场景 | 方式 |
| --- | --- |
| 四种协议下，Gemini 与未知型号解析完整、可执行 | 工程测试：随包内置配置 + 真实解析器 |
| 上游具体规则优先于 Mcode 规则；上游基线不覆盖 Mcode 规则 | 工程测试 |
| 发现与实测产出的覆盖能通过智能保存 Schema，并解析为完整配置 | 工程测试 |
| Gemini 请求的 URL、鉴权头、`generationConfig` 字段 | 适配器请求体测试 |
| 真实对话、工具调用、各思考档位 | `pnpm provider:regression`，需要真实密钥 |

## 验证记录

- 2026-12-07：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过；工程测试 `packages/services/test/discoverProviderModels.test.ts` 与 `packages/services/test/geminiProviderSettingsFlow.test.ts`（26/26）通过；适配器请求体测试 `apps/mcode-cli/packages/adapters/tests/google-generative-ai-wire.test.ts`（7/7）通过。
- 真实端点 `pnpm provider:regression`、Gemini 2.x 工具结果中的图片与 PDF、跨模型切换时的思考签名回放尚未验证。
