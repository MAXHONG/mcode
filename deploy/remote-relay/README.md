# Mcode 自建远控中转（remote.hjh.im）

Cloudflare Worker + Durable Object 实现的手机远控中转，**线协议兼容 z.ai 官方 relay V1**
（`device_register_init / auth_init / auth_challenge / auth_response / auth_ack / pair_status_* / data`），
桌面版与 Linux Web 版现有 transport 无需改协议即可接入。同一个 Worker 托管 Mcode 品牌手机页 `/remote/v4`。

- 中转：`wss://remote.hjh.im/ws`（按 `mid` 路由到同一 Durable Object 实例）
- 手机页：`https://remote.hjh.im/remote/v4`
- 健康检查：`https://remote.hjh.im/healthz`
- 鉴权：二维码携带 `pass_hash`，双方用 `HMAC-SHA256(pass_hash, nonce|role|sid)` 证明，nonce 一次性；
  同 SID 同角色新连接会踢掉旧连接（`KICKED`）。中转只透传 `data.payload`，不解析、不记录。

客户端默认使用本中转；设置 `webRemoteControlRelayProvider=zai`、远控弹窗里的「中转服务器」开关，
或环境变量 `MCODE_WEB_REMOTE_CONTROL_RELAY=zai` 可切回 z.ai 官方（备用）。两条中转的设备身份分开保存。

## 手机页按电脑端版本分流

同一个地址 `/remote/v4` 同时提供两份手机页，由 Worker 按二维码里的 `app_version` 选择：

| `app_version` | 电脑端 | 返回的页面 |
| --- | --- | --- |
| 主版本小于 4（如 `3.15.1`） | v3.15.5 – v3.15.7 | 旧页面 `legacy-v3.html`，固定由 `v3.15.7` 标签构建 |
| 4 及以上、缺失或无法识别 | v4.x | 当前代码构建的 `index.html` |

- **为什么要两份**：v4.0.0 起电脑端的 `bootstrap-response` 不再带 `tasks`，旧页面把它当非法报文丢弃，停在“桌面端响应超时”；新页面接 v3.15.7 则发不出消息，还会让 v3.15.7 的 Linux Web 服务进程退出。
- 两份页面的资源名带内容哈希，放在同一个 `assets/` 下；已打开的页面在部署后仍能加载自己的资源。
- 手机停在旧链接、电脑端已升级到 4.x 时，需要在电脑端重新扫码（旧页面识别不了新电脑端）。
- 不再需要支持 3.15.x 时，删除 Worker 里的 `usesLegacyPage`、`add-legacy-page.mjs` 和工作流中的旧页面构建步骤。

**改动远控协议或同步上游后，发版时必须重新部署手机页**，否则线上页面会与新电脑端不兼容（v4.0.0 – v4.3.0 就因此不可用）。

## 部署

推荐用下面的 GitHub 工作流。本机部署：

```bash
pnpm install --frozen-lockfile
node deploy/remote-relay/scripts/build-page.mjs        # 构建当前手机页到 deploy/remote-relay/dist

# 构建 3.15.x 用的旧页面并合入 dist
git worktree add ../mcode-legacy-page v3.15.7
(cd ../mcode-legacy-page && pnpm install --frozen-lockfile --ignore-scripts && node deploy/remote-relay/scripts/build-page.mjs)
node deploy/remote-relay/scripts/add-legacy-page.mjs ../mcode-legacy-page/deploy/remote-relay/dist/remote/v4

cd deploy/remote-relay
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... wrangler deploy
```

回滚到上一个版本：`wrangler rollback`（在 `deploy/remote-relay` 下执行，页面与 Worker 一起回退）。

## 测试

```bash
cd deploy/remote-relay && wrangler dev --local --port 8787 &
node --test test/relay.test.mjs                                     # 协议回归
node --test test/page.test.mjs                                      # 手机页分流（需先构建两份页面）
RELAY_WS_URL=wss://remote.hjh.im/ws node --test test/relay.test.mjs # 线上
PAGE_ORIGIN=https://remote.hjh.im node --test test/page.test.mjs    # 线上
MCODE_RELAY_IT_URL=wss://remote.hjh.im/ws npx vitest run packages/server/test/selfHostedRelayIntegration.test.ts
```

## CI 部署

`.github/workflows/remote-relay.yml`：在仓库 Secrets 配置 `CLOUDFLARE_API_TOKEN`（Workers 编辑权限）、`CLOUDFLARE_ACCOUNT_ID` 后，在 Actions 手动触发：构建两份手机页、在本机 workerd 跑协议与页面测试、部署 Worker、等各节点都切到新页面（`scripts/wait-live.mjs`，约 1～2 分钟）、再对线上跑同样的测试。部署前的测试失败时不会部署。
