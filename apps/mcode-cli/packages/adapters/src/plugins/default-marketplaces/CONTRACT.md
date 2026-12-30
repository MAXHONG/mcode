# 默认市场状态契约

规则见 [Mcode 插件市场](../../../../../../../docs/plugins/mcode-plugins-marketplace.md)。

- `readRemovedDefaultMarketplaceIds(storageRoot)` / `recordRemovedDefaultMarketplace(storageRoot, id)`：用户移除过的默认市场，补默认市场时跳过。官方市场承载内置插件的目录，不记录。
- `admitMcodePluginsManifest(input)`：检查新清单的名字、签名、版次，不合格时抛出 `plugin_marketplace_untrusted`；合格时记下版次。
- `isMcodePluginsManifestTrusted(manifest)`：读缓存时用，只看名字和签名。

不变量：

- 状态在 `default-marketplaces.json`，与 `known_marketplaces.json` 分开。普通刷新会重写后者，旧版客户端重写时还会丢掉不认识的字段。
- 写入都在插件存储的跨进程锁里进行，由调用方持有。
- 版次先于缓存写入，只增不减。状态文件丢失或损坏时，用签名有效的缓存的版次兜底。
