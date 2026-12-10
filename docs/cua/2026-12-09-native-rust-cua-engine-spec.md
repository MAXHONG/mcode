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
  │   └─ controllerLease: { ownerSessionId, lastActivityAt }          // 单会话控制权租约 + Kill Switch + 空闲 TTL
  │
  ├─ NativeDaemonClient (packages/mcode-cua/runtime/daemon-client.js)
  │   └─ 按需懒启动并保活单一子进程：mcode-cua-daemon --stdio
  │       ├─ 二进制解析优先级（找到第一个存在的可执行文件即用）：
  │       │   1. env `MCODE_CUA_DAEMON_BIN`（调试/测试覆盖；桌面 Host 解析到 daemon 后也经 Agent spawn env
  │       │      注入同名变量，见 §5.1，保证 node_repl 子进程与 Host 用同一份二进制）
  │       │   2. 桌面打包资源 `process.resourcesPath/cua-daemon/mcode-cua-daemon[.exe]`
  │       │   3. 包内预构建目录 `<pkg>/bin/<platform>-<arch>/mcode-cua-daemon[.exe]`
  │       │   4. 本地 Cargo 编译产物 `<pkg>/native/target/{release,debug}/mcode-cua-daemon[.exe]`
  │       │   `<pkg>` 依次尝试 ① 当前模块所在包根 ② 从模块文件与 `process.argv[1]`（CLI / 插件宿主入口）
  │       │   向上查找的 `packages/mcode-cua`（bundle 后 import.meta.url 已不在包内、源码 tsx 运行时仍能找到）。
  │       │   **绝不**从 `process.cwd()`（= 用户 workspace）向上查找：workspace 内容不可信，否则打开恶意仓库
  │       │   即可让 CUA 执行其中伪造的 daemon。非 Windows 平台候选必须具备可执行位。
  │       ├─ 找不到时 `backend = "mcode-js-fallback"`：request_access 返回 `ready: false` 与
  │       │   `daemon_unavailable_reason`（已尝试的候选路径），动作返回 `broker_unavailable`，不再假装 ready
  │       ├─ daemon 返回 `permission_denied` 后重置子进程：macOS `AXIsProcessTrusted` 有进程级缓存，
  │       │   用户授权后下一次调用由新进程重新判定，无需重启 Mcode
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
| `capture_app` | 解析 `app_ref`（未运行时尝试后台启动），采集目标窗口语义剪枝后的 AX 树（冻结句柄至 `state_id`），按需截取目标窗口栅格并返回 `{ state_id, app, window, elements, tree_text, screenshot?: { png_base64, width, height, origin_x, origin_y, scale_x, scale_y }, fingerprint, truncated? }`。`truncated: true`（缺省省略）表示树不完整：元素数达上限、单节点子元素超上限或遍历超出总 deadline；`tree_text` 末尾同时追加一行 `(tree truncated: <原因>)`，模型据此知道需要缩小范围或改用截图 |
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
   - 租约所有者是 Runtime Dispatcher（`index.js`）；每次被接纳的观察/动作刷新 `lastActivityAt`。
   - **空闲 TTL**：持有者连续 `MCODE_CUA_LEASE_IDLE_MS`（默认 120000ms，合法范围 5000–3600000，非法值回退默认）
     没有任何 CUA 调用时，下一个会话的请求可直接接管；被接管会话的冻结快照与 daemon 句柄同时释放
     （`release_session`），旧 `state_id` 返回 `element_unavailable`，不会操作到新会话的窗口。
   - 释放时机：`stop_computer_control`、`closeSession`、Runtime `dispose`、空闲 TTL 到期后被接管。
     node_repl 宿主没有会话结束回调，所以空闲 TTL 是防止「一个会话用过 CUA 后永久占有控制权」的唯一保证。
   - 同一会话内的调用永远不受 TTL 影响；正在执行中的调用不计为空闲（开始与结束都刷新活跃时间）。
7. **动作目标解析**：所有元素/坐标动作（含 `type`）的 `state_id` 统一按 `app_ref` 查找该 App 最新观察
   （`lookupStateIdForApp`），而不是会话最近一次观察，避免同一会话交替操作两个 App 时把输入打进另一个 App 的快照。
8. **冻结快照淘汰（daemon，三平台一致）**：每个会话最多保留 8 份快照，按单调序号确定性淘汰最旧者；
   淘汰时跳过「该会话内每个 App（pid）的最新一份」，除非全部快照都是各 App 的最新一份。
   `release_session` 清理该会话全部快照与 latest 指针。
9. **输入真实性**：任何外部输入工具（Linux xdotool / ydotool / wtype）退出码非 0 都返回 `action_unavailable`
   并带原因（Wayland 原生窗口需要 ydotool + ydotoold 或 wtype，或改用 AT-SPI 元素动作）；部分重复已发送时
   `action_sent: true`。`hold_seconds` 范围 (0, 10]：macOS/Windows 原生按住，Linux 用 xdotool `keydown`→等待→`keyup`
   实现，后端不支持按住时返回 `invalid_request`，绝不静默忽略。
10. **剪贴板保护**：`paste` / 回退粘贴前同时备份文本与图片剪贴板，按原类型恢复（原为空则清空）；
    恢复前等待 `MCODE_CUA_CLIPBOARD_RESTORE_DELAY_MS`（默认 350ms，上限 5000ms，非法值回退默认），
    给目标 App 读取剪贴板留出时间。
11. **不向用户前台窗口发送全局编辑按键**：`select_text` 只用无障碍原生选区（macOS `AXSelectedTextRange`、
    Windows UIA `TextPattern`、Linux AT-SPI `Text.SetSelection`）；Windows 仅在目标窗口已是前台且请求为全选时，
    才允许 SetFocus + Ctrl+A 回退，否则返回 `not_selectable`（`action_sent: false`）。`set_value` 的键盘回退
    同样先校验目标在前台（Windows/macOS），不在前台返回 `foreground_required`。
12. **Linux 超时边界**：AT-SPI 与会话总线连接设置 1s D-Bus method timeout；单次 `capture_app` 遍历总 deadline 6s，
    超时返回已收集的部分树并标记 `truncated`；子元素优先用 `GetChildren` 批量读取，单节点子元素上限 200，
    超出标记 `truncated`。Wayland portal 截图等待 Response 信号最多 5s，`file://` URI 做 percent-decode
    （支持 `~/图片` 等非 ASCII 目录）。外部命令存在性检查遍历 `PATH` 判断可执行位，不依赖 `which`。
13. **AT-SPI 状态位**：严格按 at-spi2-core `AtspiStateType` 枚举解码（ACTIVE=1、CHECKED=4、EDITABLE=7、
    ENABLED=8、FOCUSABLE=11、FOCUSED=12、SELECTED=23、SENSITIVE=24、SHOWING=25、VISIBLE=30），
    `enabled = ENABLED || SENSITIVE`。

---

## 5. 打包与跨平台构建集成

- `packages/mcode-cua/native/` 为独立 Cargo crate（`mcode-cua-daemon`），不污染 Node workspace 依赖树。
- `.github/workflows/release-desktop.yml` 的 6 平台矩阵（macOS arm64/x64、Windows x64/arm64、Linux x64/arm64）增加 `dtolnay/rust-toolchain@stable` 步骤编译对应架构 `mcode-cua-daemon`，输出至 `packages/mcode-cua/bin/<platform>-<arch>/mcode-cua-daemon[.exe]`。
- `packages/desktop/electron-builder.config.js` 的 `extraResources` 将当前目标平台二进制打入 `cua-daemon/`；macOS 下由现有签名流程一并签名并随 `.app` 公证。
  发布构建（`MCODE_REQUIRE_CUA_DAEMON=1`，仅由 `.github/workflows/release-desktop.yml` 顶层 env 设置；不以 `CI=true` 判定，因为 `ci.yml` 的桌面打包冒烟不编译 daemon）缺少当前平台 daemon 时直接失败，不产出静默降级的安装包；
  本地开发打包仍可跳过（打印警告）。AppImage 只读挂载不影响：daemon 只被执行，不写入自身目录。
- `mcode-cua` 单元测试覆盖：Rust 协议/树剪枝/Diff/坐标映射单测、Node 调度层与 SDK 端到端契约测试、以及 macOS 真机守护进程毫秒级延迟验收。

### 5.1 桌面 Agent 的 CUA 凭据注入（`packages/services/src/node.ts` → `resolveCuaAgentSpawnEnv`）

Agent spawn env 的 CUA 段由纯函数 `resolveCuaAgentSpawnEnv`（`packages/services/src/cua-permission-broker/stableCuaTransport.ts`）
统一决定，`resolveSpawnEnv` 只负责收集输入：

| 条件 | 注入 |
|---|---|
| 插件未启用 | 不注入 |
| 进程内路径（开源 producer 或 linux）但非 `desktop-local` authority（standalone-server，如 Linux Web；desktop-attached-remote） | 不注入：进程内 daemon 会直接操作 Host 所在机器的图形会话，远端 / Web Host 不在用户眼前 |
| 开源占位 producer（`@mcode/mcode-cua` 运行时导出 `MCODE_CUA_PRODUCER_RUNTIME`，与 package.json `mcodeCuaPlaceholder: true` 成对），任意 darwin/win32/linux | `{ socket: "in-process", authority: <16 字节随机 hex> }`，并在 Host 能解析到 daemon 时附带 `MCODE_CUA_DAEMON_BIN` |
| 真实 producer，darwin | 稳定 broker socket + 随机 authority（原行为） |
| 真实 producer，win32，recipe 可解析 | 稳定 named pipe + 随机 authority + recipe（原行为） |
| 真实 producer，win32，recipe 不可解析 | `MCODE_CUA_PERMISSION_BROKER_UNAVAILABLE`（原行为） |
| 真实 producer，linux | 进程内凭据（真实 producer 也没有 Linux Helper） |

修复依据（v4.2.1）：此前 Linux 分支整段缺失（node_repl 拿不到 socket → 不创建 CUA runtime）；Windows 在开源构建下
recipe 依赖 `resources/tools/cua-helper/runtime-manifest.json`，而占位包不打包该资源，导致 env 被整体替换为 UNAVAILABLE。
进程内哨兵 `in-process` 走 `createInProcessComputerUseRuntime` → `createComputerUseRuntime` → `mcode-cua-daemon`，
凭据只经 Agent spawn env 进入 CLI 的私有捕获快照，再由 bootstrap 定向注入官方 node_repl，不进入 Bash/其它 MCP。

### 5.2 设置页权限状态（开源 producer）

开源构建的 Helper 安装器是会 reject 的占位，旧实现使设置页永远停在 idle。`cuaPermissionService.getStatus` 在
开源 producer 下改为直接查询 daemon 的 `health`（只读，不弹系统授权框），映射为
`{ grantOwner: "Mcode", accessibility, screenRecording, accessibilityProbeOk, screenCaptureProbeOk: false }`；
daemon 不可用时返回 `available: false` + 原因。Linux 同样可用（AT-SPI / 截图后端探测结果）。
`restartHelper` 在开源 producer 下重置 daemon 进程（让 macOS 重新判定 AX 授权），不涉及 Helper 安装器。
