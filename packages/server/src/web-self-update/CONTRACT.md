# web-self-update

Linux Web 发行版在线升级（`/api/web-update/status|apply|restart`）。

- `releaseManifest.ts`：纯规则——严格 SemVer 与 SemVer §11 优先级、`mcode-<version>.tar.gz` 文件名、必填 sha256、归档 URL 布局、官方更新源的签名准入（`@mcode/shared/update-signature`）。`readReleaseNotes` 读取更新要点：没有或签名无效时返回 `undefined`，不影响准入。
- `webSelfUpdateRoutes.ts`：在 Hono app 上注册路由；流式下载（60 秒空闲超时、边写边算 SHA-256）、解压、原子切换 `current`、清理旧版本，失败信息通过 status 的 `error` 字段返回，更新要点随 `state.releaseNotes` 返回。
- 规则必须与 `scripts/mcode-distribution/self-update.mjs`（`mcode update`）一致；`scripts/mcode-distribution.test.mjs` 对两侧跑同一组用例。
- 只在 `MCODE_WEB_UPGRADE_ENABLED=1`（发行包启动器）时启用；重启前先调用装配方给的 `beforeRestart` 收尾（自己限时，失败也继续），再以退出码 75 交给启动器监管进程。
