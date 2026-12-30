# Mcode 插件市场：客户端规则

客户端怎样登记、校验和显示默认市场 `mcode-plugins`。怎么发布见[发布连接器插件市场](./connector-marketplace-publishing.md)，产品规则见[第三方连接器 Spec](../connectors/2026-12-23-connector-plugins-spec.md) 第 6 节。

## 身份

- id 是 `mcode-plugins`，地址是 `https://mcode.hjh.im/plugins/marketplace.json`。两者写在 `packages/shared/src/plugin-marketplaces.ts`，发布后不能改：id 是每个插件完整 id 的一部分，地址写在老用户的登记记录里。
- 这个 id 只能对应这个地址。用户添加的市场、本地目录、用户配置里的声明都不能用这个名字，照抄签过名的清单放到别处也不行。
- 它和 `zcode-plugins-official` 是两个市场，目录、缓存和插件 id 都不混用。

## 登记

默认市场不写进用户的配置文件，而是登记在 CLI 的 `~/.mcode/cli/plugins/known_marketplaces.json`。每次打开插件商店或刷新时补上缺少的，所以老用户升级后自动出现，其他记录不动。

- 用 `mcode plugins marketplace remove` 移除过的默认市场不再补回。按原地址添加、点名刷新或点名安装它的插件时恢复。`zcode-plugins-official` 例外，它承载内置插件的目录，移除后仍会补回。
- 升级前用户自己加过同名市场的，记录换成内置地址；旧目录没有有效签名，不再使用。

## 清单校验

清单是普通的市场清单，顶层多三个字段：

| 字段        | 内容                                                                     |
| ----------- | ------------------------------------------------------------------------ |
| `revision`  | 正整数，每次改动加 1                                                     |
| `revoked`   | `[{ name, versions: string[] 或 "*", reason: { "zh-CN", "en-US" } }]`    |
| `signature` | Ed25519 签名（base64），私钥和公钥与[更新签名](../update-signing.md)相同 |

待签内容是 `mcode-plugin-marketplace-v1\n` 加上去掉 `signature`、按键名递归排序的紧凑 JSON。规范化和验签在 `packages/shared/src/plugin-marketplace-signature`，发布脚本和客户端用同一份。

取到新清单时依次检查名字、签名、版次；版次比接受过的最大值小就拒绝，相等可以接受。任何一项不合格都不采用，继续用上一份。

- 接受过的最大版次记在同目录的 `default-marketplaces.json`，和移除过的默认市场放在一起。不放进 `known_marketplaces.json`：那个文件每次刷新都重写，旧版客户端还会丢掉不认识的字段。
- 版次先记下再替换缓存。中途失败时，同一份清单下次仍可采用，更旧的回不来。
- 读缓存时再验一次签名，所以没有签名的旧目录和被改过的缓存都等于没有缓存，安装时会重新取。
- 插件包由清单里的 `sha256` 核对，没有写或对不上都不安装。

`revoked` 原样留在缓存 `marketplaces/mcode-plugins/marketplace.json` 里，由连接器服务读取并停止对应的程序。

## 失败时怎么显示

| 诊断码                           | 情况                             | 商店里                                                                                                     |
| -------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `plugin_marketplace_unavailable` | 断网、404、超时、返回的不是 JSON | 以前读到过：不提示，已有的目录照常可用。从来没有读到过：顶部和市场来源里说明“还没有读到”，不显示“暂无插件” |
| `plugin_marketplace_untrusted`   | 名字、签名或版次不对             | 顶部和市场来源里说明新清单没有采用                                                                         |

点“刷新”后的提示说清楚是哪个市场，用市场的显示名称；还没有读到过的，不说“现在显示的是上一次的”，也不说“都是最新”。

命令行里，刷新全部市场时读不到它只算提醒；点名刷新它时如实报失败。
