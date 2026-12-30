# 更新清单签名契约

纯函数模块，不做 IO、不持有状态。维护者操作与密钥管理见 [更新签名](../../../../docs/update-signing.md)。

- `TRUSTED_UPDATE_PUBLIC_KEYS`：客户端信任的公钥，唯一来源。为空表示未启用签名。
- `checkUpdateManifestSignature(fileName, text)`：桌面端 `latest*.yml`，在解析 YAML 之前对原文校验。
- `checkReleaseManifestSignature(base, manifest, signature)`：命令行 / Web 发行包的 `latest.json`，在格式校验之后调用。
- `checkSignature(payload, signature, trustedKeys, subject)`：Ed25519 校验本身，供 `plugin-marketplace-signature` 复用。
- `checkReleaseNotesSignature(base, version, notes, signature)`：`latest.json` 里的更新要点。结果只决定是否显示要点，不影响更新。
- `splitUpdateManifest` / `joinUpdateManifest` / `updateManifestPayload` / `releaseManifestPayload` / `releaseNotesPayload`：签名工具 `scripts/ci/update-signing.mjs` 与校验共用的格式定义。

不变量：

- 信任列表非空时，官方更新源的清单缺少签名、签名格式错误或不匹配都返回 `ok: false`，调用方必须停止更新。
- 签名内容包含用途前缀；`latest*.yml` 还包含文件名。一个文件的签名不能用于另一个文件。
- `index.ts` 只使用 Node 内置模块和可擦除的类型语法，不得引用其他文件：`scripts/build-mcode.mjs` 去掉类型后把它写成发行包的 `bin/update-signature.mjs`。
