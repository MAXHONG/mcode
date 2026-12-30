# 更新签名

更新清单和安装包都放在官网存储（Cloudflare R2）里。清单中的 SHA-512 / SHA-256 只能发现传输损坏：拿到存储写权限的人可以同时替换安装包和哈希。更新签名用一把不在存储里的私钥给清单签名，客户端用内置公钥校验，签名不对就不下载。

## 校验规则

| 更新方式                           | 清单          | 签名位置                                | 签名覆盖的内容                 |
| ---------------------------------- | ------------- | --------------------------------------- | ------------------------------ |
| 桌面端（Windows / Linux / macOS）  | `latest*.yml` | 文件最后一行注释 `# mcode-signature: …` | 文件名和签名行之前的全部内容   |
| `mcode update`、Linux Web 在线升级 | `latest.json` | `signature` 字段                        | `version`、`tarball`、`sha256` |
| 网页版更新按钮上的更新要点         | `latest.json` | `releaseNotesSignature` 字段            | `version`、`releaseNotes`      |

- 算法是 Ed25519。公钥列表 `TRUSTED_UPDATE_PUBLIC_KEYS` 位于 `packages/shared/src/update-signature/index.ts`，是唯一来源。
- 列表为空：未启用签名，客户端沿用 HTTPS + 哈希校验，发版只给出警告。
- 列表非空：官方更新源（`mcode.hjh.im` 与官方仓库的 GitHub Releases）的清单缺少签名、签名损坏或不匹配，都拒绝更新。
- 更新要点单独签名，因为已安装的客户端只认三个字段的 `signature`。要点只用于展示：签名缺失或无效时不显示，更新照常。
- 用 `MCODE_DIST_BASE_URL` 指定的自建更新源不要求签名，由部署者自己负责。
- 插件市场 `mcode-plugins` 的清单也用同一把私钥签名、同一组公钥校验。待签内容的前缀不同（`mcode-plugin-marketplace-v1`），两边的签名不能互换。见[发布连接器插件市场](plugins/connector-marketplace-publishing.md)。
- 4.3.0 及更早的客户端会忽略签名行和 `signature` 字段，可以照常更新到带签名的版本。

签名不覆盖以下情况：

- 首次安装。官网下载的安装包、`install.sh` 由浏览器或 curl 直接获取，此时还没有内置公钥。
- 远程开发组件 `mcode-server-*.tar.gz`。它们的哈希同样来自官网存储。
- 扣住新版本不发。攻击者可以让客户端查不到更新，但不能让客户端安装未签名的内容，也不能降级。
- GitHub 仓库被接管。日常私钥存放在仓库 Secret 里，能改发版工作流的人可以使用它。

## 启用（一次性）

已启用：两个公钥于 2026-12-22 写入。以下步骤用于重新生成密钥。

私钥只在维护者自己的设备上生成，不要提交到仓库，也不要发到聊天里。两种方式任选一种：

- **网页**：在私密网页“更新签名设置”里按步骤操作，不需要安装软件。密钥在浏览器里生成，两把私钥保存在同一个备份文件 `mcode-update-signing-backup.txt` 中，页面会检查备份是否完好。
- **命令行**（Node.js 24）：在仓库目录运行 `node scripts/ci/update-signing.mjs generate ~/mcode-update-keys`，目标目录必须在仓库之外。会生成日常私钥 `mcode-update-signing-key.pem` 和备用私钥 `mcode-update-signing-backup-key.pem`，并打印两个公钥。

然后：

1. 把日常私钥存为仓库 Secret `MCODE_UPDATE_SIGNING_KEY`：在 [新建 Secret](https://github.com/MAXHONG/mcode/settings/secrets/actions/new) 页面粘贴从 `-----BEGIN PRIVATE KEY-----` 到 `-----END PRIVATE KEY-----` 的完整内容。
2. 把两把私钥备份到密码管理器或离线介质。备用私钥不要放到 GitHub。
3. 把两个公钥按“日常、备用”的顺序写入 `TRUSTED_UPDATE_PUBLIC_KEYS` 并合并到 `main`。`Check update signing key` 工作流会自动核对 Secret 与公钥是否配对，不配对时先改正 Secret，再重新运行它。
4. 发布新版本。从这个版本开始，客户端强制校验签名。

## 发版时

`release-desktop.yml` 自动完成签名，不需要额外操作：

1. 合并更新清单后、创建 GitHub Release 之前签名，并用客户端的同一套规则复核。
2. 同步官网前按最终文件重算哈希并重新签名，上传后逐字节比对官网返回的清单。

客户端已内置公钥时，Secret 缺失、内容无效或与公钥不匹配都会让工作流在发布任何文件之前失败。

检查已发布的清单：把 `latest*.yml`、`latest.json` 下载到同一目录（保持原文件名），运行 `node scripts/ci/update-signing.mjs verify <目录>`。

## 密钥丢失、泄露与轮换

客户端同时信任日常和备用两个公钥，因此可以直接切换：

1. 把备用私钥设为 `MCODE_UPDATE_SIGNING_KEY`，再手动运行 `Check update signing key` 核对。已安装的客户端可以继续更新，不需要改动。
   随后运行一次 `Publish plugin marketplace`，让插件市场的清单也换成新钥匙的签名。
2. 重新生成一把密钥作为新的备用。
3. 把 `TRUSTED_UPDATE_PUBLIC_KEYS` 改为“现用公钥、新备用公钥”，删除旧公钥，发布新版本。

日常私钥泄露时立即执行。还没更新到新版本的客户端仍信任旧公钥，所以要同时更换 R2 令牌，让攻击者无法写入更新源。

两把私钥都丢失时，已安装的客户端无法再自动更新，用户只能到官网重新下载安装。
