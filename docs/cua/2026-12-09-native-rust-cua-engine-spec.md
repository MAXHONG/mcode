# Mcode Native Rust Computer Use Engine Spec（`mcode-cua-daemon`）

> 日期：2026-12-09  
> 目标：构建统一跨平台（macOS / Windows / Linux X11 & Wayland）的原生 Rust 常驻守护进程引擎，全面对齐 Mcode `computer-use-client.mjs`（v3 SDK）契约，并在响应速度、无障碍精度、后台非抢占能力、Wayland 原生支持与安全边界上超越传统子进程/脚本方案。

---

## 1. 设计目标与核心优势

| 维度 | 规格目标 |
|---|---|
| **零冷启动延迟** | 单一常驻原生二进制 `mcode-cua-daemon`（NDJSON over stdio），进程预热一次，常规 AX 观察 < 20ms，语义动作 < 5ms |
| **全平台一等公民** | **macOS**（AXUIElement + CoreGraphics）、**Windows**（Win32 COM `IUIAutomation` + `PrintWindow` + `SendInput`）、**Linux**（原生 D-Bus `AT-SPI2` + `xdg-desktop-portal` ScreenCast/RemoteDesktop + X11 `XTest` / `x11rb` 回退） |
| **四层操控阶梯（后台优先、绝不无故抢焦点）** | ① 原生语义动作（`AXPress` / `UIA InvokePattern` / `AT-SPI2 Action.DoAction`）→ ② 原生值/选区直写（`AXValue` / `ValuePattern` / `EditableText`）→ ③ 后台窗口级抓帧（不激活前置窗口）→ ④ 硬件级键鼠注入（仅 `strategy: "event"` 或语义回退且前台校验通过时） |
| **100% 协议对齐与安全不变量** | 完整支持 `computer-use-client.mjs` 全部 14 个工具方法、`state_id` / `frame_id` 强绑定、冻结 Native Handle 槽位、`disable_diffing` / `tree_shown_to_model`、增量树 Diff、`[effect_evidence unchanged]` 告知、剪贴板自动保护还原、Fail-Closed 权限/窗口错误码 |
| **平滑降级** | 未预编译原生二进制的纯 JS 开发或单测环境自动降级至 `@mcode/mcode-cua` 内置 JS 回退引擎，保证全套测试零门槛通过 |

---

## 2. 架构与状态所有权

```text
Agent (node_repl Worker)
  │  computer-use-client.mjs (无跨 cell 状态，每 cell 重新 getApp 绑定)
  ▼  Unix socket / Named Pipe (per-call ledger token)
NodeReplCuaBroker (apps/mcode-cli/packages/node-repl-host)
  │  runtime.execute({ toolName, arguments, context, signal })
  ▼
@mcode/mcode-cua Runtime Dispatcher (packages/mcode-cua/index.js)
  ├─ 唯一会话状态所有者：
  │   ├─ sessionMap: Map<sessionId, SessionState>
  │   │    ├─ shownTreeByScope: Map<scopeKey, RenderedTreeSnapshot>   // 模型已看见的树基线（仅 tree_shown_to_model !== false 更新）
  │   │    ├─ latestStateByScope: Map<scopeKey, ObservationSnapshot>  // 最新观察（含 state_id, elements, app, window, fingerprint）
  │   │    ├─ framesById: Map<frameId, FrameBinding>                  // 精确栅格坐标映射 (origin, scale, width, height, appScope)
  │   │    └─ latestActionableFrameId: string | null
  │   └─ controllerLease: { ownerSessionId, acquiredAt }              // 单会话控制权租约 + Kill Switch
  │
  ├─ NativeDaemonClient (packages/mcode-cua/daemon-client.js)
  │   └─ 按需懒启动并保活单一子进程：mcode-cua-daemon --stdio
  │       ├─ 二进制解析优先级：
  │       │   1. env `MCODE_CUA_DAEMON_BIN`（调试/测试覆盖）
  │       │   2. 桌面打包资源 `process.resourcesPath/cua-daemon/mcode-cua-daemon[.exe]`
  │       │   3. 包内预构建目录 `packages/mcode-cua/bin/<platform>-<arch>/mcode-cua-daemon[.exe]`
  │       │   4. 本地 Cargo 编译产物 `packages/mcode-cua/native/target/release/mcode-cua-daemon[.exe]`
  │       └─ 请求并发控制：单通道顺序队列（防止并发输入交错），支持 AbortSignal 超时与取消
  │
  ▼  NDJSON over stdin/stdout (1 line JSON request → 1 line JSON response)
mcode-cua-daemon (Rust 单二进制原生引擎，packages/mcode-cua/native)
  ├─ NativeHandleStore：按 state_id 冻结原生控件句柄（macOS AXUIElement / Windows UIA Element / Linux AT-SPI2 Address）
  ├─ 平台引擎 trait `NativePlatform`：
  │   ├─ platform/macos.rs   : AXUIElement FFI + CGWindowList + CGEvent + NSPasteboard
  │   ├─ platform/windows.rs : windows-rs COM IUIAutomation + PrintWindow + SendInput + Win32 Clipboard
  │   └─ platform/linux.rs   : zbus AT-SPI2 + xdg-desktop-portal + x11rb/XTest + clipboard
  └─ 图像编码：原生快速 PNG/JPEG 编码 + 自适应长边缩放（默认 ≤ 1568px）输出精确 `scale_x` / `scale_y`
```

---

## 3. Daemon NDJSON 协议规范

所有通信经由 `stdin` / `stdout` 行分隔 JSON（NDJSON），`stderr` 仅输出结构化诊断日志（不混入协议流）。

### 3.1 请求与响应信封

```jsonc
// Request
{ "id": "req-1", "method": "capture_app", "params": { ... } }

// Response (ok)
{ "id": "req-1", "ok": true, "result": { ... } }

// Response (error)
{
  "id": "req-1",
  "ok": false,
  "error": {
    "code": "element_unavailable",
    "message": "Element #42 is no longer valid in the target window",
    "action_sent": false
  }
}
```

### 3.2 核心原生原语方法

| Method | 说明 |
|---|---|
| `health` | 返回 daemon 版本、平台、后端能力（`ax_tree`, `window_capture`, `wayland_portal`, `xtest`, `background_actions`）与权限状态 |
| `request_access` | 探测/请求系统权限（macOS AX + ScreenRecording、Linux AT-SPI2 + Wayland Portal 会话预热、Windows UIA 就绪检查） |
| `list_apps` | 返回 `[{ pid, name, bundle_id, active }]` |
| `list_windows` | 按 `app_ref` 返回 `[{ index, window_id, pid, title, subrole?, bounds: [x,y,w,h], main, focused, onscreen, text_preview? }]` |
| `capture_app` | 解析 `app_ref`（未运行时尝试后台启动），采集目标窗口语义剪枝后的 AX 树（冻结句柄至 `state_id`），按需截取目标窗口栅格并返回 `{ state_id, app, window, elements, tree_lines, screenshot?: { png_base64, width, height, origin_x, origin_y, scale_x, scale_y }, fingerprint }` |
| `click` | `target`（element index 或物理屏幕坐标）+ `mouse_button` + `click_count` + `modifiers` + `strategy` (`auto`/`a11y`/`event`)；`auto` 优先走原生语义 `AXPress`/`Invoke`/`DoAction`（后台安全） |
| `drag` | 起点与终点平滑插值拖拽（支持修饰键与 `strategy`） |
| `scroll` | 优先语义滚动容器，回退滚轮事件（支持 `up/down/left/right` + `pages`） |
| `set_value` | 优先原生 `AXValue` / `ValuePattern.SetValue` / `EditableText.SetTextContents` 后台直写；不可直写时返回 `not_settable` 或按 `auto` 回退全选+无痕粘贴 |
| `select_text` | 优先原生 `AXSelectedTextRange` / `TextPattern` / `AT-SPI2 Text.SetSelection` 按 `[start, length]` 选中 |
| `type_text` | 原生 Unicode 文本输入（支持中文与非 ASCII 字符，不依赖美式键盘布局） |
| `key` | 标准化快捷键与组合键（支持 `repeat`、`hold_seconds`、`cmd`/`ctrl`/`alt`/`shift`/`super` 与功能键） |
| `paste` | 备份原剪贴板 → 写入 `text`（支持 `text`/`html`）→ 触发系统粘贴 → 延迟恢复用户原剪贴板 |
| `perform_action` | 对冻结句柄执行指定语义动作（如 `Press`, `Show Menu`, `Expand`, `Collapse`, `Toggle`, `Select`, `Focus`, `Raise`） |
| `release_session` | 释放该会话缓存的所有冻结句柄与窗口缓存 |

---

## 4. 关键行为与防回归不变量

1. **`app_ref` 统一解析**：支持 `{ name }`、`{ bundle_id }`、`{ pid }` 及可选 `window_id`。当显式绑定 `window_id` 且窗口不存在时，返回 `window.window_id_fallback = true` 或抛出 `STALE_STATE`，绝不静默操作错误窗口。
2. **Diff 基线不变量**：
   - `getApp()` 发起的观察带 `tree_shown_to_model: false`，更新 `latestStateByScope`，**绝不**更新 `shownTreeByScope`。
   - 仅当 `tree_shown_to_model !== false` 且 `disable_diffing !== true` 且存在该 `(app, window)` 上次展示给模型的快照时，才返回结构化 Diff（`+ [i] ...` / `- [i] ...` / `~ [i] ...`），其余情况返回完整树。
3. **`effect_evidence` 变化检测**：每次 `capture_app` 计算轻量级结构指纹（窗口标题 + 元素签名哈希）；当同一目标在执行过变更动作后立刻重新观察且指纹逐字节相同，附带告知文本块 `[effect_evidence unchanged]`。
4. **`frame_id` 精确坐标映射**：
   - 截图响应附带 `{"image_ref":{"frame_id":"..."}}` 独立文本块；
   - 坐标动作传入 `{ type: "coordinate", x, y, frame_id? }` 时，按对应 `FrameBinding` 将栅格像素转换为屏幕物理坐标：`screen_x = origin_x + x / scale_x`，`screen_y = origin_y + y / scale_y`；若 `app_ref` 与该帧所属应用不匹配则 fail-closed。
5. **`strategy: "event"` 前台守卫**：显式指定 `strategy: "event"` 时，若目标应用/窗口不在前台，拒绝发送全局输入并返回 `foreground_required`（`action_sent: false`）。
6. **单会话租约与 Kill Switch**：支持 `stop_computer_control` 立即释放冻结句柄并中止进行中的操作。

---

## 5. 打包与跨平台构建集成

- `packages/mcode-cua/native/` 为独立 Cargo crate（`mcode-cua-daemon`），不污染 Node workspace 依赖树。
- `.github/workflows/release-desktop.yml` 的 6 平台矩阵（macOS arm64/x64、Windows x64/arm64、Linux x64/arm64）增加 `dtolnay/rust-toolchain@stable` 步骤编译对应架构 `mcode-cua-daemon`，输出至 `packages/mcode-cua/bin/<platform>-<arch>/mcode-cua-daemon[.exe]`。
- `packages/desktop/electron-builder.config.js` 的 `extraResources` 将当前目标平台二进制打入 `cua-daemon/`；macOS 下由现有签名流程一并签名并随 `.app` 公证。
- `mcode-cua` 单元测试覆盖：Rust 协议/树剪枝/Diff/坐标映射单测、Node 调度层与 SDK 端到端契约测试、以及 macOS 真机守护进程毫秒级延迟验收。
