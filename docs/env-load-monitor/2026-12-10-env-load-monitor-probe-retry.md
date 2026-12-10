# 环境负载监控：能力探测与重试（Env Load Monitor）

> 日期：2026-12-10
> 范围：`packages/ui/src/env-load-monitor/WorkspaceEnvironmentLoadBar.tsx`（侧栏底部负载条）。

## 背景与缺陷

旧实现首次 `systemService.getEnvironmentLoad()` 失败就把 `unsupported` 置为 `true` 且永不重置：

- 切换到另一个工作区（尤其本地 ↔ 远程）或 `systemService` 实例变化时不会重新探测；
- 远端暂时不可达、首次采样超时等临时失败，也会让负载条在本次会话中被永久隐藏；
- 文案用 `isZh ? … : …` 硬编码中英文，其它 8 种界面语言只能看到英文，也不走 react-intl。

## 状态所有者与规则

负载条的探测状态是 UI 局部状态，所有者是组件自身，不写入 store，不跨窗口广播。

1. **探测键**：`(systemService 实例, workspaceIdentity?.trim() || workspacePath || "")`。键变化时清空 `load` 与 `unsupported`、复位退避计数，重新开始探测。
2. **不支持（永久隐藏）**：只有对端明确不认识该方法（`isProxyMethodNotFoundError(error, "getEnvironmentLoad")`，即旧版 Host / 远端返回 `Method not found: getEnvironmentLoad`），或 `systemService.getEnvironmentLoad` 不是函数时，才判定为不支持。不支持状态只对当前探测键生效，键变化后重新探测。
3. **临时失败**：其它错误视为临时失败。尚未拿到过数据时，按 30s → 60s → 120s → 240s → 300s（上限 5 分钟）退避重试；期间负载条保持隐藏，不展示错误。拿到过数据后的单次失败保留上一次数据，下一个 5s 轮询照常重试，并复位退避。
4. **轮询节奏不变**：成功后每 5s 采样一次；窗口隐藏或失焦时暂停（包括退避定时器到点时窗口不活跃，则等窗口重新激活再采样）。
5. **国际化**：文案 key 统一使用 `envLoadMonitor.*` 前缀，至少提供 `zh-CN` 与 `en-US`；其它语言缺 key 时按 `LOCALE_MESSAGES` 回退 en-US。

```text
探测键变化 ──► reset(load=null, unsupported=false, backoff=0)
                 │
                 ▼
             sample() ──成功──► 展示；5s 轮询；backoff=0
                 │
                 ├─ Method not found / 无方法 ──► unsupported=true（仅当前键）
                 │
                 └─ 其它错误 ──► 未拿到过数据：按 30s·2^n（≤5min）退避重试
                                 已拿到过数据：保留旧数据，5s 后照常重试
```

## 验收（运行时）

- 本地工作区负载条正常展示，5s 刷新；窗口失焦后暂停，回到前台恢复。
- 连接一个不提供 `getEnvironmentLoad` 的旧远端：负载条隐藏；切回本地工作区后负载条恢复展示。
- 模拟首次采样抛出普通错误：负载条隐藏，约 30s 后自动重试成功并展示。
- 切换界面语言（中文 / 英文 / 其它语言）后，暂停提示、按钮标题、「本机 / 远程主机 / Docker / 沙盒」、「内存 / 核」等文案随语言变化。

App 业务单测已退役，以上场景通过桌面 / Web 运行时验证；本次提交仅完成类型检查与 Lint，运行时验证见交付报告。
