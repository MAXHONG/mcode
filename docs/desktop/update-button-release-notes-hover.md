# Update Button Release Notes Hover

> Mcode 的更新说明来源以下面「Mcode：说明从哪里来」一节为准。「背景」「设计」里关于 CI 和服务端 manifest 的部分描述的是上游 ZCode 的发布链路，Mcode 不使用。

## Mcode：说明从哪里来

2026-12-24 之前，Mcode 的发版流程没有把说明写进更新清单，所以桌面端虽然支持悬停显示，按钮上只有版本号；网页版的状态接口也不带说明。现在的链路：

```text
docs/releases/v<版本>.md
  └─ release-notes.mjs attach（发版时，签名之前）── 提炼要点
       ├─ latest*.yml  的 releaseNotes ─ 整份清单签名 ─→ 桌面端 autoUpdater ─→ 更新按钮
       └─ latest.json  的 releaseNotes ─ 单独签名 ────→ 网页版服务端 /api/web-update/status ─→ 更新按钮
```

- **只显示要点。** 浮层很小，全文放不下。规则是：列表项取开头的加粗句；加粗的不是完整句子时取整条；正文段落只在以加粗句开头时取那一句；其余省略。末尾附完整说明的链接。没有可提炼的内容时显示全文。
- **写说明的人要注意**：每条开头的加粗句会单独出现在按钮上，脱离后文也要能看懂。运行 `node scripts/ci/release-notes.mjs check` 可以看到按钮上会显示什么。
- **说明不影响更新。** 缺少说明时按钮退回只显示版本号，更新照常。网页版的说明签名无效时只丢弃说明。
- **已安装的旧版桌面端不用改动**，读到带说明的清单就会显示。网页版要先升级到带有本功能的版本，才能在下一次更新时看到。
- 说明只有中文，其他界面语言也显示中文。
- 桌面端拿到说明后，会按 [Post-Update Release Notes](post-update-release-notes.md) 把它持久化，用于重启后恢复待安装状态。

## 背景

桌面端自动更新下载完成后，左上角更新按钮只展示“可安装更新”的入口。发布链路已经把单版本 changelog 注入到 update feed 的 `releaseNotes` 中，但 renderer 当前不会在按钮 hover 时展示这份内容。

## 目标

- 更新按钮 hover 时展示当前正在下载或可安装版本的更新日志。
- 展示内容跟随界面语言：`zh-CN` 优先展示中文 changelog，`en-US` 优先展示英文 changelog。
- 不改变自动检查、下载、安装更新的主流程。
- 不在 hover 时新增网络请求，避免 update feed/CDN 状态影响 UI 响应。

## 设计

CI 收集桌面产物时继续保留 electron-updater 兼容的 `releaseName` / `releaseNotes` 字段，同时在 update YAML 中追加 `releaseNotesByLocale`。该字段包含 `zh-CN` 与 `en-US` 的标题和 Markdown，供新版本客户端直接从 `update-downloaded` 事件 payload 读取。

main 进程在 `update-available` 时就把多语言 release notes 规范化为 `PostUpdateReleaseNotesPayload.releaseNotesByLocale`，并随 `update-available` / `download-progress` 状态广播给 renderer；下载完成后继续随 `update-downloaded` 状态广播，并持久化给安装后弹窗使用。旧的 `onUpdateReady(version)` 事件只保留兼容用途，按钮展示详细内容以 `UpdateStatePayload.releaseNotes` 为准。

main 进程会把 electron-updater 当前读取到的 manifest 作为 `zh-CN` 内容；需要补齐英文说明时，会用同一个服务端 manifest 接口再次拉取并合并为 `en-US` 内容。补充请求沿用当前 `platform` / `device_mid` / `channel` 查询参数和 `X-Platform` / `X-Release-Channel` / `X-Device-Mid` header。这个补充读取只影响 release notes payload，不参与版本判断、下载 URL 解析或安装包校验，避免改变自动更新主流程。

UI 层复用现有 tooltip 与 Markdown 渲染能力：没有 release notes 时保持原来的短 tooltip；有 release notes 时，hover 下载中按钮或更新按钮展示一个紧凑的浮层，标题固定显示当前语言下的 `v{version} 更新日志` / `v{version} Release Notes`，标题下方仅显示按当前语言格式化后的 feed `releaseDate` 日期，不额外加“更新日期”或 “Release date” 前缀，正文渲染对应 Markdown。若当前语言没有对应内容，则回退到 payload 的默认 Markdown。按钮可见短文案、aria label、确认弹窗与下载中提示都走 i18n。

## 验证

- 要点提炼、写入清单：`scripts/test/release-notes.test.mjs`；要点签名、旧客户端兼容、补发流程：`scripts/test/update-signing.test.mjs`。
- 改动清单格式后，合并前用已发布的客户端实测：桌面端悬停能看到要点、能下载更新，`mcode update` 和网页版在线升级成功。

上游的验证范围：

- YAML 注入测试覆盖 `releaseNotesByLocale`。
- 自动更新 main 进程测试覆盖 `update-available`、`download-progress`、`update-downloaded` 状态携带 release notes。
- UI 单测覆盖 hover tooltip 按当前 locale 选择中文/英文 Markdown。
- main 进程测试覆盖默认 feed 与英文 sibling feed 合并后随状态广播给 renderer。
