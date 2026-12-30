# 插件市场清单签名契约

纯函数模块，不做 IO、不持有状态。规则见 [Mcode 插件市场](../../../../docs/plugins/mcode-plugins-marketplace.md)，发布步骤见 [发布插件市场](../../../../docs/plugins/connector-marketplace-publishing.md)。

- `pluginMarketplacePayload(document)`：待签名内容。发布脚本签它，客户端验它。
- `checkPluginMarketplaceSignature(document)`：校验顶层 `signature`。公钥来自 `update-signature` 的 `TRUSTED_UPDATE_PUBLIC_KEYS`，不另设一份。
- `readPluginMarketplaceRevision(document)`：版次；不是正整数返回 `null`。
- `readPluginRevocations(document)` / `findPluginRevocation(...)`：紧急停用名单。

不变量：

- `document` 是 `JSON.parse` 的结果。规范化按键名递归排序、不留空白，顶层 `signature` 不参与，其余字段（包括以后新增的）全部受签名保护。
- 用途前缀是 `mcode-plugin-marketplace-v1`，更新清单的签名不能用于市场清单，反过来也不行。
- 版次和停用名单只能从签名校验过的清单里读。
- `index.ts` 要能由 Node 直接加载：只用 Node 内置模块、`@mcode/shared` 的子路径和可擦除的类型语法。
