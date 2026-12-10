# env-load-monitor

侧栏底部的实时环境负载条（CPU / 内存 / 硬件详情浮层）。规则见 [探测与重试 spec](../../../../docs/env-load-monitor/2026-12-10-env-load-monitor-probe-retry.md)。

不变量：

- 探测状态是组件局部状态，按 `(systemService, workspaceIdentity || workspacePath)` 重置，不写入 store；
- 只有 `Method not found: getEnvironmentLoad`（或方法不存在）才判定为不支持，其它失败按 30s 起、最长 5 分钟退避重试；
- 窗口隐藏或失焦时暂停采样；文案统一走 react-intl 的 `envLoadMonitor.*` key。
