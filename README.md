# Mcode

<div align="center">
  <img src="public/logo/icons/1024x1024.png" alt="Mcode" width="128" height="128" />
</div>
<p align="center">
  简体中文 | <a href="README.en.md">English</a> ·
  <a href="https://mcode.hjh.im">官网</a> ·
  <a href="https://mcode.hjh.im/cn#downloads">下载安装包</a>
</p>

> **非官方声明**：Mcode 是基于 [ZCode](https://github.com/zai-org/ZCode)（Apache License 2.0）修改的**非官方社区版本**，与 Z.ai / 智谱（Zhipu AI）及 ZCode 官方**没有任何关联**，也未获其认可或授权。"ZCode"、"Z.ai"、"智谱"、"GLM" 等名称和标识归其各自权利人所有，本项目仅为说明兼容性而提及。使用 Z.ai 账号登录、Coding Plan 订阅及相关服务时，须遵守 Z.ai 的用户协议与服务条款；相关服务能否使用由 Z.ai 决定，本项目不作任何保证。修改内容见 [REBRAND.md](REBRAND.md)，原始许可证见 [LICENSE](LICENSE)。

Mcode 是 AI 编程工作台，提供桌面应用、浏览器界面和终端 Agent。本仓库包含客户端、后端服务、共享 UI，以及 Agent CLI 与运行时源码。

> Mcode 基于开源项目 [zai-org/ZCode](https://github.com/zai-org/ZCode)（Apache-2.0）改名构建，仅更换产品名称、品牌资源与核心标识，
> 功能保持一致，并继续使用 Z.ai / BigModel 账号登录、Coding Plan 与官方插件市场。改名范围与保留项见 [REBRAND.md](REBRAND.md)。

## 下载

在官网 **<https://mcode.hjh.im>** 下载最新安装包（[全部版本](https://mcode.hjh.im/cn/releases)；同时发布在本仓库 [Releases](https://github.com/MAXHONG/mcode/releases)）：

| 平台                  | 文件                                                       |
| --------------------- | ---------------------------------------------------------- |
| macOS（Apple 芯片）    | `Mcode-<版本>-mac-arm64.dmg`                                 |
| macOS（Intel 芯片）    | `Mcode-<版本>-mac-x64.dmg`                                   |
| Windows x64           | `Mcode-<版本>-win-x64.exe`                                   |
| Windows ARM64         | `Mcode-<版本>-win-arm64.exe`                                 |
| Linux x64             | `.deb`（Debian/Ubuntu）、`.rpm`（Fedora/RHEL）、`.AppImage`、`.pkg.tar.zst`（Arch） |
| Linux ARM64           | 同上，文件名含 `arm64` / `aarch64`                             |
| 命令行 / Web（无界面服务器） | `mcode-<版本>.tar.gz` + `install.sh`（需要 Node.js 24+，见下文）    |

macOS 安装包已使用 Developer ID 签名并经过苹果公证，可以直接打开；如果提示“无法验证开发者”或“已损坏”，通常是早期版本的 DMG，请从官网下载最新版覆盖安装。Windows 安装包没有代码签名，SmartScreen 提示时选择「更多信息 → 仍要运行」。

### 无界面 Linux 服务器（Web 模式）

```bash
# 需要 Node.js 24+
curl -fsSL https://mcode.hjh.im/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
mcode --web --host 0.0.0.0 --port 3030 --no-open --workspace ~/project
```

用同一内网的浏览器打开终端打印的带 `?token=` 地址即可。离线安装：先下载 `install.sh` 与 `mcode-<版本>.tar.gz`，再执行 `MCODE_DIST_ARCHIVE=./mcode-<版本>.tar.gz sh install.sh`。模型配置、systemd 开机自启与安全须知见 [docs/linux-headless-web.md](docs/linux-headless-web.md)。

### 自动更新

Mcode 启动后会定期从官网更新源 `https://mcode.hjh.im/download/latest/`（各平台 `latest*.yml`）检查新版本：

- **Windows**：提示新版本后可在应用内下载，重启时自动安装。
- **Linux**：应用内下载后点击「重启以更新」，Mcode 会先在运行中完成安装（deb/rpm/pacman 弹出系统授权窗口，AppImage 直接替换文件）并核对已安装版本，成功后才重启到新版本；授权取消或安装失败时应用不退出，更新窗口会显示原因、可复制的手动安装命令与重试按钮（v4.2.1 起）。
- **macOS**：应用内下载后点击「重启以更新」，原地完成安装。自行编译的未签名版本可设置 `MCODE_MAC_SIGNED_UPDATES=0`，改为打开官网下载页手动安装。

v3.15.6 起从官网检查更新。v3.15.2 – v3.15.5 仍读取 GitHub Releases（仓库已公开，可正常检查），会先自动升级到 v3.15.6，之后改从官网更新；v3.15.1 及更早版本没有自动更新，需要手动从官网安装一次。命令行 / Web 版重新执行 `curl -fsSL https://mcode.hjh.im/install.sh | sh` 即可升级。

官网源码在私有仓库 `MAXHONG/mcode-web`（Hono + Cloudflare Pages + R2）。发版工作流用 `scripts/ci/fix-update-manifests.mjs` 修正更新清单、用 `scripts/ci/publish-website-release.mjs` 把每个 Release 的产物同步到官网的 R2 桶；两个仓库只通过 R2 布局（`releases/<版本>/<文件>`、`channels/stable.json`）对接。

## 更新

- 2026-12-30 · v4.8.0 — **连接器可以用插件加了**。除了内置的钉钉和飞书，现在可以在 设置 › 连接 里去插件市场装别人写好的连接器，把更多产品的文档同步到资料库；第一个是 WebDAV 网盘（坚果云、Nextcloud、ownCloud 和支持 WebDAV 的 NAS），只读取，不会修改网盘里的文件。插件带来的连接器 AI 只能读，公司文档助手改不了它的文档；要在网页上登录的，用系统浏览器打开。装了不等于能运行：先写清楚它是谁做的、能做什么、会连接哪里，你点了允许才能登录；以后的版本要的更多，会停下来等你重新允许。也可以照着 [开发指南](docs/connectors/connector-plugin-guide.md) 自己写一个。**mcode 限制不了插件联网，也限制不了它连接这台电脑上的其他服务**，只允许你信得过的。插件在 Windows、macOS、Linux 上都用本机模拟的网盘跑过，**没有连过真实的网盘**。规则见 [第三方连接器说明](docs/connectors/2026-12-23-connector-plugins-spec.md)。
- 2026-12-24 · v4.7.1 — **连接钉钉、飞书一步做完，并新增“AI 阅读”**。点一次“连接”，扫码后在官方页面同意两次，mcode 就自动选好你的文档和看得到的知识库，在后台开始同步；每同意一项马上保存，中途退出不丢。收发消息改到 收件箱 里单独开启，在线表格等授权用到时再补。打开钉钉、飞书文档后点“AI 阅读”，就能在旁边问整份内容，回答下面由程序写明读了多少、哪里没读到；你提问以后才用你的账号从官方接口读正文，发给你选的模型，AI 不看你打开的网页。**真实账号只验证过钉钉的登录和列出知识库**，其余还没有验证。规则见 [连接器说明](docs/connectors/2026-12-23-connectors-spec.md) 和 [公司文档助手说明](docs/document-assistant/2026-12-23-document-assistant-spec.md)。
- 2026-12-24 · v4.7.0 — **公司文档助手：用一句话让 AI 改钉钉、飞书文档**。在 资料库 › 文档助手 里选好文档，或在桌面版打开公司文档后点“放大编辑”，直接说要做什么：AI 先读文档，列出要改哪里、多少处和改前改后的例子，你同意一次，它就连续做完，再逐项写明做了什么、哪几处没做、还有什么要你自己办。可以筛选、填写、加行、改写段落、处理评论，钉钉在线表格还能排序；删除、清空、改写大半篇要单独打勾。中途停下或断了，回来说一句“接着做”就从没做的地方继续。30 天内可以逐处退回，钉钉文字文档和在线表格 3 天内还能整篇退回。修改走官方接口，算在你名下，相关内容会发给你在资料库里选的模型；AI 不看你打开的网页，手机远控暂不开放。桌面版连接钉钉、飞书时，官方登录页直接显示在 mcode 里，可以扫码，也可以用账号密码登录。**还没有用真实的钉钉、飞书账号和真实模型验证过**。规则见 [公司文档助手说明](docs/document-assistant/2026-12-23-document-assistant-spec.md)。
- 2026-12-24 · v4.6.1 — **补齐 macOS 和 Windows 安装包**。4.6.0 有两个文件名只差大小写，在 macOS 和 Windows 上构建失败，只发出了 Linux 版本；这一版三个系统都有，功能与 4.6.0 相同。发版前的检查现在会拦住这类文件名。
- 2026-12-23 · v4.6.0 — **收件箱：钉钉、飞书里要你处理的消息集中到一处**。在 设置 › 连接 里给账号授权收消息，左侧就会出现“收件箱”：默认只看单聊、@你和回复你的，选好模型后自动分类，写出摘要、待办和回复草稿，AI 写的回复都由你看过、点了才发（要在授权时勾上发消息）。还可以自己写好原话、逐条开启固定自动回复，或者向公司里能单聊的钉钉智能体提问（实验，默认关闭）。手机远控里也能看、能改草稿、能确认发送。消息存在本机，默认保留 30 天，还没处理完的最多留 90 天；没有给收件箱选模型之前，不会把消息发给任何模型。**还没有用真实的钉钉、飞书账号验证过**。规则见 [收件箱说明](docs/inbox/2026-12-23-inbox-spec.md)。
- 2026-12-23 · v4.5.0 — **登录钉钉和飞书，公司文档自动进资料库**。在 设置 › 连接 里用自己的账号登录，在官方页面同意后选择知识库，mcode 会登记里面的文档并整理要点，之后在对话框里提问，答案会写明出自哪份文档。不用管理员也能连，公司用自己的统一登录（CAS）也走官方页面；企业管理员可以关闭这种连接方式。还可以在右侧直接打开钉钉、飞书文档和公司智能体网页，和对话并排，要编辑时展开放大；这些网页用单独的登录，AI 看不到。没有在资料库里指定模型之前，不会把文档内容发给任何模型。**还没有用真实的钉钉、飞书账号验证过**，遇到问题时连接页会显示原因。规则见 [连接器说明](docs/connectors/2026-12-23-connectors-spec.md) 和 [公司网址说明](docs/browser-use/2026-12-23-company-sites-spec.md)。
- 2026-12-23 · v4.4.0 — **新增资料库**。把公司的 Word、Excel、PDF、Markdown、CSV、网页或文本文件导入侧栏的「资料库」，AI 会逐篇记下要点和出处。在输入框打开「公司资料」后提问，例如“11 月我们部门有多少 UIOC”，答案会逐条附上出自哪份文档的哪一节，点开就能看原文。表格里的数量由程序统计；没整理好或打不开的文档会在答案下面列明。没有在资料库里指定模型之前，不会把任何内容发给模型；负责整理和回答的 AI 没有命令行和联网权限。文档卡片、要点和问答记录只存在运行 mcode 的电脑上，手机远控暂不开放。规则见 [资料库说明](docs/library/2026-12-22-library-spec.md)。
- 2026-12-22 · v4.3.2 — **安全修复**。远程 MCP 服务的登录凭据现在绑定到登录时的授权服务器：服务改用另一个授权服务器时，不再把已保存的凭据发过去，而是要求重新授权。修复 Windows 上启动本地 MCP 服务时的命令注入风险。Electron 升级到 44.13.3，并升级一批有高危漏洞的依赖；暂缓的部分和原因见 [依赖漏洞说明](docs/security/dependency-vulnerabilities.md)。应用内更新从本版起校验签名，见 [更新签名](docs/update-signing.md)。
- 2026-12-22 · v4.3.1 — **修复网页版无法对话**。4.0.1 至 4.3.0 的 `mcode --web` 会把本机误当成远端设备，新建任务或继续对话报 `project.remote-project-required`、`project.host-offline`。升级后第一次启动会自动把已有的项目、任务和定时任务归回本机；之后若退回这些旧版本，旧版网页会看不到它们，重新升级即可恢复。**更新与发版**：客户端已加入更新清单的签名校验，尚未启用；修复安装依赖时随机丢文件导致部分平台缺安装包的问题；每个 PR 合并前自动检查。
- 2026-12-14 · v4.3.0 — **展开 MCP 查看工具**。在设置中点击服务旁的工具数量，查看工具名、说明和仅供应用使用的标记。可按名称或说明搜索。已就绪的服务先显示结果，慢连接不再阻塞新服务加入会话。修复 Windows 路径含空格时参数被拆分、自定义 `Path` 被覆盖、用户目录不一致和多个进程同时准备内置 npm 时偶发失败的问题。独立 Web 版可读写服务器上的 MCP 配置。写入失败时保留原设置并提示。收藏夹和消息弹窗删除收藏后，均可在 5 秒内点击「撤销」。修复 Gemini 4 在 Google generateContent 请求中遗漏思考摘要选项的问题。
- 2026-12-10：v4.2.1 — ① **修复 Ubuntu / Linux 桌面版点击「重启以更新」后仍是旧版本**：根因（Docker 实测确认）是旧流程先关闭服务、再在退出阶段同步执行 pkexec，授权取消/拒绝时只能静默重启回旧版；且 Electron `app.relaunch()` 拉起的新实例带 `NoNewPrivs=1`，此后 pkexec 必然报 `must be setuid root`，形成「点更新 → 重启 → 仍旧版」循环；此外 `dpkg -i` 失败时 `apt-get -f` 成功会被误判为安装成功。现改为应用仍在运行时完成安装并核对已安装版本，成功后才退出并以保留提权能力的方式启动新版本；失败时不退出，更新窗口显示原因、手动安装命令与重试按钮。**4.0.17 / 4.2.0 的 Linux 用户需手动一次**：完全退出 Mcode 后从应用菜单重新打开再点更新，或下载后执行 `sudo apt install ./Mcode-4.2.1-linux-amd64.deb`（arm64 为 `arm64.deb`），此后即可正常应用内更新；② **收藏夹界面全面重做**：双栏列表 + 详情布局、标签筛选与搜索、存储目录菜单、回复底部按钮显示已收藏状态、手机远控下隐藏收藏入口，补齐中英文文案；收藏服务层改为串行写入、按消息去重、恢复去重与索引缓存；③ **Linux Web 在线升级 / `mcode update` 加固**：强制 SHA-256 校验、符合 SemVer 的预发布版本比较、流式下载空闲超时、旧版本清理，Web 升级下载失败时给出提示；④ **电脑控制（Computer Use）修复**：Linux / Windows 进程内凭据注入、CLI 独立模式支持 Linux、AT-SPI 状态位、租约空闲超时、快照有序淘汰、Linux 输入退出码检查、Wayland portal 与 D-Bus 超时、剪贴板图片还原、`set_value` 前台守卫、Windows UIA `select_text` 与守护进程查找安全加固；⑤ 环境负载监控失败退避重试与国际化。
- 2026-12-09：v4.2.0 — 完整同步上游 ZCode `v4.1.2` + `v4.2.0`（commit `82a618d4`），带来 50+ 项稳定性/安全修复与重磅新功能，同时 **100% 完整保留全部 Mcode 自研特性、隐私加固与自动更新重启保护**：① 上游新功能：远程项目 Worktree 统一管理、右侧面板文本/PDF/视频/Office 附件直接预览及 >10 页 PDF 分页按需读取、同项目会话共用 MCP 进程开关、浏览器任务操控本地 Chrome/Edge、目录与变更区 Git 快速提交/推送菜单、用本应用打开文件加入会话、新增 Google Interactions 协议与 Gemini 4 / MiniMax M4 / TokenHub 模板、附件上限提至 10 个、新增西班牙语/巴西葡语等五种界面语言；② 上游核心修复：优化 Agent 输出/思考重复循环、Windows 卸载与更新清理清单校验防误删、升级数据迁移中断可恢复、默认模式修改记忆文件前请求确认、工作流脚本防伪造命令、修复更改数据目录后项目记忆读取路径、特殊字符会话卡死、切换深浅主题代码块不刷新、Linux 窗口圆角裁剪、SFTP 断连挂起、`.ts` 误判视频等；③ **自动更新与 Mcode 定制回归核对**：确认桌面端自动更新源保持 `https://mcode.hjh.im/download/latest/`、跳过 z.ai 强更门控、Windows 未签名构建通过 `shouldVerifyWindowsUpdateSignature()` 门控正常原地重启更新、macOS 默认应用内原地更新、3 分钟自动检测与 Linux Web `/api/web-update/*` + `mcode update`、本地收藏夹与 `.md`/`.txt` 导出、原生 Rust `mcode-cua-daemon`、首屏免登录直达模型配置、环境负载监控与全部隐私加固均完好无损。
- 2026-12-09：v4.0.17 — 新增「本地收藏夹（Favorites）」与「单条回复 / 整段对话导出（`.md` / `.txt`）」全套能力（Desktop 与 Linux Web 共用）：① 每条模型回复底部新增「收藏（支持自定义标题、多标签、项目名推荐标签、备注与置顶）」和「导出为 Markdown (`.md`) / 纯文本 (`.txt`)」按钮；② 对话顶部新增「导出整段对话（`.md` / `.txt`）」下拉入口；③ 左侧导航新增「收藏夹」独立管理页，支持全文搜索、多标签组合筛选、置顶、Markdown 预览与编辑、一键引用到新任务、按筛选批量合并导出、打开/自定义本地目录；④ 所有收藏以开放标准 YAML Frontmatter `.md` 文件原子保存至 `~/.mcode/favorites/`（支持自定义到 Obsidian / iCloud 等目录），独立于程序安装目录升级重装绝不丢失，删除走 `.trash/` 软删除并支持 5 秒撤销恢复。
- 2026-12-09：v4.0.16 — ① **首次启动免登录直达模型配置**：全新安装未配置模型时不再用全屏 Z.ai 登录页拦截无账号用户，直接进入主界面并打开「模型设置」，自由选择 OpenAI / Anthropic / Gemini / DeepSeek / Ollama / 自定义兼容模型，需要登录 Z.ai / BigModel 时再在设置内按需登录；② **自动更新检测周期缩短为 3 分钟**（桌面端与 Linux Web 版同步生效）；③ **Linux Web 版支持点击在线升级 & CLI 新增 `mcode update` 命令**：通过 `/api/web-update/*` 每 3 分钟自动检测新版本、点击下载（严格校验 SHA-256）并原地无缝重启生效；④ **清理 CLI / Web 品牌残留与引导优化**：将 CLI TUI 启动大号 ASCII 字符画由 `ZCODE` 替换为 `MCODE`，清理多语言残留 `zcode.z.ai` 链接，并在 CLI 提示中明确给出 `/login`、`mcode --web` 与 `mcode update` 引导。
- 2026-12-09：v4.0.15 — 加固原生 Rust Computer Use 守护进程（`mcode-cua-daemon`）跨平台稳定性与边界安全：① 修复 Linux（`zbus` 运行时特性与 D-Bus 类型）与 Windows（`PrintWindow` 模块导入）跨平台编译并通过三端静态编译检查；② Windows 启用 Per-Monitor DPI V2 感知防止高缩放屏坐标偏移；③ Linux Wayland `xdg-desktop-portal` 改为先订阅 `handle_token` 信号再调用截屏，消除极速响应死锁；④ 多 App 会话按应用隔离 `state_id`、`paste` 增加前台应用守卫防止误粘到用户前台窗口、新增全黑/全透明空白帧快速采样检测与守护进程超时自动重启自愈。
- 2026-12-09：v4.0.14 — 全面升级原生 Rust 跨平台 Computer Use 引擎（`mcode-cua-daemon`，单二进制仅 ~700KB）：① 常驻 NDJSON 守护进程取代子进程冷启动，macOS 应用枚举 ~4ms、增量 AX 观察 ~5ms；② 全平台四层原生操控（macOS `AXUIElement`+`CGWindowList`+`CGEvent`、Windows COM `IUIAutomation`+`PrintWindow`+`SendInput`、Linux 纯 Rust `zbus` 直连 `AT-SPI2` + `xdg-desktop-portal` Wayland + `x11rb` X11）；③ 100% 对齐 v3 SDK 契约，支持冻结原生句柄后台点击/直写（不抢用户焦点）、语义剪枝与增量树 Diff、精确 HiDPI `frame_id` 坐标映射、`[effect_evidence unchanged]` 变更校验及剪贴板无痕保护还原；④ 接入 6 平台 CI 自动构建随包分发。
- 2026-12-08：v4.0.13 — ① 修复「模型设置 → 智谱」登录后侧栏同时出现两个同名 `Start Plan` 导致混淆的问题：登录后仅展示当前登录账号对应区域的唯一 Start Plan，并将名称与图标明确区分为 `Z.ai Start Plan`（Z.ai 图标）与 `BigModel Start Plan`（BigModel 图标），同时保留上方 `Z.ai` / `BigModel` 双主入口二选一登录；② 彻底打通 Ubuntu / Linux 桌面版「电脑控制（Computer Use）」全链路：放开设置页、插件页与输入框入口的 Linux 桌面门控，将开源 `@mcode/mcode-cua` 进程内运行时接入桌面 Host 与 `node-repl-host`，并增强 Ubuntu GNOME Wayland 下的 AT-SPI2 窗口枚举与截屏回退。
- 2026-12-08：v4.0.12 — 优化 Anthropic 协议「发现模型」体验：当 Base URL 带 `/v1` 且 `/v1/models` 返回 404 时自动回退尝试无 `/v1` 的 `/models` 路径；若所有候选地址均返回 404（服务端未开放 `/models` 列表接口），展示清晰指引提示用户通过「添加模型」手动输入模型 ID 并自动套用智能配置。
- 2026-12-08：v4.0.11 — 修复 Gemini 与新版 Claude 模型在智能配置下不显示思考过程的问题：① 为原生 Google Gemini 协议（Gemini 3/4 与 Gemini 2.5）在 `generationConfig.thinkingConfig` 中显式开启 `"includeThoughts": true`；② 为 `anthropic-messages` 协议下的 Claude 4.6/4.7/4.8/5/5.5（含 `claude-opus-5-5`、`claude-sonnet-5-5` 等）在 `thinking` 中显式开启 `"display": "summarized"`（解决 Anthropic adaptive thinking 默认省略思考文本的问题）；③ 修复内置规则合成时 `modelApiRules` 错插到上游 `.*` catch-all 之前导致 Mcode 协议规则被覆盖的问题。
- 2026-12-08：v4.0.10 — ① 修复 Windows 应用内下载更新后点击「重启以更新」无反应且不重启的问题：社区未签名 Windows 构建不再执行强 Authenticode 签名校验（仍完整保留 HTTPS + `latest.yml` SHA-512 校验），并在更新启动失败时弹出明确错误提示（注：4.0.0–4.0.9 的旧版 Windows 用户需从官网下载覆盖安装一次 `v4.0.10`，此后即可正常应用内一键重启更新）；② 将对话「工作中」加载动效中的残留 ZCode 点阵 `Z` 图标替换为 Mcode 点阵 `M` 图标。
- 2026-12-07：v4.0.9 — 全面优化 Windows 启动性能、CPU 占用与安全软件（EDR/杀软）兼容性：① 预装文档工具（Python/LibreOffice/Pandoc 等）改为默认按需安装（可在设置页手动开启），避免启动即静默解压 1GB+ 未签名文件引发 CPU 100% 与全盘实时查杀；② Windows Explorer 右键菜单改为持久化指纹幂等写入并顺序执行，消除每次启动并发拉起 8 个 `reg.exe` 改注册表触发 EDR 告警的问题；③ 实时环境负载监控（仍默认开启）在 Windows 上彻底移除 `powershell.exe` WMI 查询、成功 RPC 日志降为 `debug` 零落盘、轮询放宽至 5s 且窗口失焦/隐藏即刻暂停；④ 遥测默认关闭时跳过后台 20 万文件目录扫描与 10 秒高频资源采样；⑤ 递归文件监听过滤 `node_modules`、`.git/objects`、`.next` 等高频构建目录噪声。
- 2026-12-07：v4.0.8 — ① 重构模型规则为独立受管层（`packages/provider/src/mcode-model-rules/`），在内置规则合成时紧跟 catch-all 基线生效，上游具体规则优先且更新内置配置不再丢失 Mcode 规则；② 修复添加模型保存时的 5 项 Schema 校验错误，发现模型改为写入合法稀疏覆盖并准确区分“是否命中具体规则”，未命中时触发图片输入实测；③ 补齐 Google Gemini（`google-generative-ai`）协议的 `maxOutputTokens` 与 Gemini 3/4 `thinkingLevel` 参数映射，兼容 Gemini 流式首帧与中转包装错误体。
- 2026-11-27：v4.0.7 — ① 新增原生 **Google Gemini 协议（`google-generative-ai`）** 全链路支持（基于 `@ai-sdk/google`），在模型供应商设置中可直接选择 `Google Gemini (/v1beta/models)`，完整支持对话、工具调用、多模态、`/v1beta/models` 模型发现与 `generateContent` 能力探测；② 升级「添加模型 → 智能配置（`resolveModelConfig`）」，手动输入最新模型 ID（Gemini 2/2.5/3/4、Claude 4/4.5/4.6、GPT-5/o3/o4、混元 `hy-latest`/`hy-flash-latest`、千问 `qwen-max-latest`/`qwen3`/`3.5`、GLM-4.5~5、DeepSeek、Kimi K2、豆包 Seed、MiniMax M1/M2、Grok 3/4 等）即可自动填充上下文窗口、最大输出、视觉与推理参数。
- 2026-11-27：v4.0.6 — 实时环境负载监控新增鼠标悬停硬件详情浮层（进程内仅采一次、零轮询开销），展示 CPU 型号/核数/规格（如 `Apple M4 · 10 核 · 4P+6E`）、内存容量与类型/频率（如 `LPDDR5` / `DDR5 · 5600 MHz`）、运行环境与主机名。
- 2026-11-27：v4.0.5 — 将实时环境负载监控拆分为独立受管 UI 模块（`packages/ui/src/env-load-monitor/`）便于后续独立定制样式；优化 macOS 内存统计（按 `vm_stat` 扣除可回收文件缓存，与系统「活动监视器」口径一致）。
- 2026-11-27：v4.0.4 — 新增超低开销实时环境负载监控条（桌面端含 Linux 与 Web 网页版全端支持）：侧边栏底部实时展示当前运行环境的 CPU 与内存进度条，自动识别本机、Docker 容器（cgroup v2/v1 真实配额）、沙盒与远程主机；零外部子进程、1 秒服务端防抖缓存、页面隐藏自动暂停，并支持一键暂停/开启。
- 2026-11-27：v4.0.3 — 升级「发现模型」为三层智能能力识别：解析网关自带元数据、扩充混元（`hy-latest` / `hy-flash-latest`）与通义千问（`qwen-max-latest` / `qwen-max-flash-latest`）等最新多模态家族规则，并在添加未知模型时默认自动发送极轻量 1×1 PNG 探针实测视觉与推理能力。
- 2026-11-27：v4.0.2 — 修复 macOS 已签名公证构建点击更新仍跳转官网的问题，恢复应用内直接下载并原地重启安装（与 ZCode 一致）；修复 macOS 下 Computer Use `list_apps` 在 JXA 中的进程列表解析。
- 2026-11-27：v4.0.1 — ① 解除插件商店按登录区域隐藏限制，补齐官方/社区全部插件并内置 `superpowers` 工程工作流插件；② 新增「发现模型」按钮（桌面端含 Linux 与网页版全端支持），填完 API 地址与 Key 后自动拉取 `/models` 并按软件内置参数框架匹配上下文长度、视觉、推理等能力一键批量添加；③ 新增跨平台开源 Computer Use（电脑控制）运行时，支持 Ubuntu/Linux（X11/Wayland）、macOS 与 Windows。
- 2026-11-27：v4.0.0 — 同步上游 ZCode v4.0.0（跨越 v3.17.2 / v3.18.2 / v4.0.0，包含文档预装工具链、Regional OAuth 登录优化、远控与远程开发稳定性修复、多语言支持增强等）。完整保留全部 Mcode 二开能力（`mcode.hjh.im` 官网自动更新、自建手机远控中转 `remote.hjh.im` 方案 A、远程开发自建组件方案 B、Linux Web 账号密码登录、钉钉机器人、Mcode 品牌资源）及全部隐私加固策略。
- 2026-10-30：v3.17.1 — 同步上游 ZCode v3.17.1（Electron 44、远控 V2 新架构、手机日志/推送、设备列表页等）。手机远控仍默认走 Mcode 自建中转 `remote.hjh.im`（relay V1，扫码免登录），z.ai 官方中转（V2，需登录 z.ai）作为备用；远程开发（SSH/WSL/Docker）组件统一为 Mcode 命名并改由 mcode.hjh.im 自建分发。隐私加固：只保留 z.ai/智谱账号登录与模型调用外联，问题反馈（日志/截图上传）、手机推送事件上报、会话分享发布、Sites 默认启用全部关闭，遥测默认关闭。
- 2026-10-22：v3.15.7 — 新增钉钉机器人渠道：企业内部应用 + Stream 模式长连接（无需公网回调地址），在「机器人」里填写 Client ID / Client Secret 后单聊发送 `/bind` 绑定；支持单聊、群聊 @ 回复、Markdown 长消息分段、图片/文件/语音（语音识别文本）、编号选项、定时任务结果回推，多窗口只保持一条连接。详见 `docs/bots.md`。
- 2026-10-22：v3.15.6 — 上线官网 <https://mcode.hjh.im>（参考 ZCode 官网，中英文，下载区自动识别系统，版本历史页），源码在私有仓库 `MAXHONG/mcode-web`，安装包与更新清单托管在 Cloudflare R2；桌面端自动更新源改为 `https://mcode.hjh.im/download/latest/`（私有仓库的 GitHub Releases 匿名 404，此前客户端收不到更新）；未签名 macOS 提示更新时打开官网下载页；`install.sh` 默认从官网下载，`curl -fsSL https://mcode.hjh.im/install.sh | sh` 匿名可用；发版工作流新增「Publish to website」步骤（仓库 Secrets `CLOUDFLARE_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`，令牌仅限 `mcode-releases` 桶）；Linux 包元数据 homepage 与分享文案链接改为官网。
- 2026-10-20：v3.15.5 — 手机远控默认改走 Mcode 自建中转 `remote.hjh.im`（Cloudflare Worker + Durable Object，协议兼容官方 relay V1，同域托管 Mcode 品牌手机页），不再依赖 z.ai relay 是否继续开放；远控弹窗新增「中转服务器」开关，可切回 Z.ai 官方作为备用（`MCODE_WEB_REMOTE_CONTROL_RELAY=zai` 亦可），两条中转的设备身份分开保存。桌面版与 Linux Web 版均生效。部署说明见 `deploy/remote-relay/README.md`。
- 2026-10-16：未发版（main）— Linux Web 版新增账号密码登录：首次用令牌链接打开时可在网页创建账号，设置后令牌链接不能再登录浏览器，侧栏账户菜单可修改密码 / 退出，服务器上 `mcode passwd` 管理（scrypt 哈希、失败锁定、会话签名）；修复 macOS 安装包签名不完整（自 3.15.1 起，浏览器下载后首次打开会提示“已损坏”）：打包最后对整个 .app 重新 ad-hoc 签名并 `codesign --verify --deep --strict` 校验，失败即构建失败；Linux 无界面 Web 版支持手机扫码远控：配对与 z.ai relay 中转迁到服务端（`@mcode/server`），Web 侧栏新增二维码入口，`MCODE_WEB_REMOTE_CONTROL=0` 可关闭；修复二维码页 `app_version` 用了 z.ai 未提供的版本号导致手机页 404（改用上游版本号）；更新无头部署文档（OAuth 可在无头机器完成、移除过时 FAQ）。
- 2026-10-16：v3.15.4 — 移植官方 ZCode 3.15.3 修复（登录身份验证失败、重复弹出新手引导、弱网卡住引导判断、多 Agent / 连续调用部分请求失败）；隐私加固：反馈 / 截图 / 诊断日志不再上传 z.ai 与阿里云 OSS（改为 GitHub Issues + 本地导出日志），营销弹窗默认关闭，ARMS / 事件上报 / Agent OTLP 须显式 `MCODE_ALLOW_TELEMETRY=1` 才会编入；设置页同时显示 Z.ai 与 BigModel Coding Plan，二选一登录；新增 Mcode 品牌手机远控页面的 GitHub Pages 自托管工作流（`MCODE_WEB_REMOTE_CONTROL_URL=mcode` 启用）。
- 2026-10-16：v3.15.3 — 新增命令行 / Web 发行包（`mcode-<版本>.tar.gz` + `install.sh`，随 Release 发布），可在无界面 Linux 上 `mcode --web` 提供内网浏览器访问，附 systemd 开机自启示例与部署文档；已配置个人模型（如 OpenAI 兼容网关）时不再强制弹出“连接账号”登录页；Web 模式默认始终启用访问令牌、支持 `Authorization: Bearer`、拒绝跨站 WebSocket（CSWSH），令牌比较改为常量时间；`install.sh` 校验 SHA-256、检查 Node.js ≥ 24、支持 GitHub Releases 与离线安装；`pnpm build:mcode` 修复开箱构建失败；发布工作流默认只读权限、构建任务不再持有可写令牌。
- 2026-10-15：v3.15.2 — 应用内自动更新（GitHub Releases）；新增 Windows ARM64、Linux x64/ARM64 安装包；界面 logo 全部改为 Mcode。
- 2026-10-14：基于 ZCode v3.15.1 改名为 Mcode v3.15.1。

## 发布新版本（维护者）

**发布铁律**：每个验证没有严重问题的版本，都必须合并到 `main`、更新 README / 文档 / 版本号，并发布 GitHub Release。完整清单见 [AGENTS.md](AGENTS.md#版本发布铁律maxhongmcode必须遵守)。

1. 完成验证：`pnpm typecheck`、`pnpm lint`、受影响单测、`node --test scripts/mcode-distribution.test.mjs`。
2. **同步上游防回归强制核查**（合并上游代码时必检）：确认桌面更新源为 `https://mcode.hjh.im/download/latest/`、跳过 z.ai 强更门控、Windows 未签名原地重启保护（`shouldVerifyWindowsUpdateSignature()`）与 macOS 原地更新保护未被覆盖、3 分钟更新检测周期、Linux Web `/api/web-update/*` + `mcode update` 与 Linux 桌面「先安装校验、再退出重启」（不得回退为 `app.relaunch()`）完好，并在 Release 记录中明确留痕。
3. 修改根目录 `package.json` 的 `version`，写好 `docs/releases/v<版本>.md`（本版更新内容，会成为 Release 说明），并更新 `README.md` / `README.en.md` 的「更新」章节与相关文档。
4. 提交到分支 → PR → 等 PR checks 通过 → 合并到 `main`。
5. 合并后自动发布：`main` 的检查通过、且该版本还没发布时，自动启动 GitHub Actions「Release Desktop」，不需要手动推标签（规则见 [GitHub Actions](docs/github-actions.md#自动发布)）。
6. 「Release Desktop」会编译全部平台桌面安装包与命令行 / Web 发行包，发布为最新 Release，并同步到官网 <https://mcode.hjh.im>（R2）；已安装的桌面客户端随后会收到更新提醒。
7. 检查工作流成功、Release 资产齐全、官网 `https://mcode.hjh.im/download/latest/latest.yml` 已是新版本。

`mcodeUpstreamVersion` 表示当前同步的上游 ZCode 版本（用于兼容 z.ai 官方远控页版本号），只有同步上游代码时才需要修改。

## 初始化

准备 Git、Node.js **24.14.0** 和 pnpm **10.33.2**，版本以 [mise.toml](mise.toml) 为准。以下开发和打包命令均在仓库根目录执行。

```bash
pnpm bootstrap
```

`pnpm bootstrap` 安装 workspace 依赖、准备桌面本地运行资源，再执行 `build:bootstrap`。

Agent CLI 与运行时源码位于 [apps/mcode-cli/](apps/mcode-cli/)，作为普通目录随本仓库一起克隆，无需单独拉取或初始化 Git submodule。

根据需要选择其他初始化或构建入口：

| 命令                           | 用途                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| `pnpm install`                 | 安装依赖                                                          |
| `pnpm prepare:desktop-runtime` | 准备桌面运行资源，默认包含远程资源准备                            |
| `pnpm prepare:remote-assets`   | 单独准备远程运行资源                                              |
| `pnpm bootstrap:with-remote`   | 初始化依赖、本地与远程资源，并串行构建相关包；跳过桌面应用 bundle |
| `pnpm build`                   | 递归执行各 workspace 包的构建脚本，包括包内的资源准备步骤         |

默认 `bootstrap` 跳过远程资源准备，适合本地桌面开发。使用远程工作区或验证远程发行资源时，再运行对应准备命令。

## 开发与运行

### 桌面版

```bash
pnpm dev:desktop

# 使用测试环境
pnpm dev:desktop:test
```

`pnpm dev:desktop` 默认等同于 `pnpm dev:desktop:prod`，使用生产服务配置。启动脚本会准备本地运行资源、构建桌面 Agent，再启动 Electron 和源码监听。

需要独立开发数据目录时，可设置 `MCODE_DATA_BASE_DIR`。例如在 macOS / Linux 中：

```bash
MCODE_DATA_BASE_DIR="$HOME/.mcode-dev-home" pnpm dev:desktop:test
```

### 远程功能（SSH/WSL）

先执行 `pnpm bootstrap:with-remote` 准备远程资源（mock-cdn），再 `pnpm dev:desktop`；连接远程项目时资源选择「本地下载后上传」。开发态资源取自本地 `packages/desktop/mock-cdn` 和本地构建产物，经 SFTP 上传到远程，不访问 CDN。

### Web 开发

修改 Web 或后端源码时，使用开发模式：

```bash
pnpm dev:web

# 指定后端工作区（macOS / Linux）
MCODE_SERVER_WORKSPACE=/path/to/project pnpm dev:web
```

该命令同时启动 Web 开发服务器（默认 `http://localhost:5173`）和后端（默认 `http://localhost:3030`）；浏览器访问前者。`/ws` 和一般 `/api` 请求代理到本地后端，`/api/v1/oauth/token` 单独代理到当前配置的产品服务。

Agent 源码修改后，执行 `pnpm --filter @mcode/cli... build` 并重启服务。需要验证完整发行包时，按下方“Mcode 命令行版”打包章节解压运行。

### Mcode 命令行版

命令行发行包包含 TUI、Web 和 Agent，统一使用 `mcode` 启动：无参数进入 TUI；第一个参数为 `--web` 时启动 Web；其他参数交给现有 Agent CLI 处理。两种模式都在本机运行，无需 Electron。

```bash
# 默认进入终端交互界面
mcode

# 启动 Web 界面
mcode --web

# 指定项目和端口，不自动打开浏览器
mcode --web --workspace /path/to/project --port 3030 --no-open

# 查看 CLI 或 Web 参数
mcode --help
mcode --web --help
```

Web 模式默认工作目录为当前目录，监听 `127.0.0.1`，自动选择空闲端口并打开浏览器。**v3.15.3 起始终启用访问令牌**（包括本机监听），访问终端输出的带 `?token=` 链接，浏览器随后用 Cookie 保存令牌；按 `Ctrl+C` 停止服务。局域网访问可使用 `--host 0.0.0.0`。可通过 `--token` 或环境变量 `MCODE_WEB_TOKEN` 固定令牌，`--no-token` 关闭令牌认证（仅限可信的单用户机器）。脚本调用 API 时使用 `Authorization: Bearer <token>`。浏览器发起的跨站 WebSocket 会被拒绝；反向代理域名与服务 Host 不一致时，用 `MCODE_SERVER_ALLOWED_ORIGINS` 放行。无界面 Linux 部署见 [docs/linux-headless-web.md](docs/linux-headless-web.md)。

直接启动通用 Web 服务的 HTTP 入口时，通过 `MCODE_SERVER_AUTH_TOKEN` 配置 API／WebSocket 认证；通过程序接口创建服务时，使用 `authToken` 选项（额外允许的 WebSocket Origin 用 `allowedOrigins`）。

构建方式见下方打包章节。`pnpm build:mcode` 只生成发行包，不会替换 `PATH` 中已有的 `mcode`。如果命令仍指向旧安装或其他源码目录，macOS / Linux 可用 `command -v mcode` 检查，Windows 可用 `where.exe mcode` 检查。

### CLI 源码开发

CLI 的模型配置、非交互调用、工具与扩展、批量评测和轨迹记录见 [CLI 使用指南](apps/mcode-cli/docs/usage/README.md)。

直接开发 TUI 或 Agent 时，运行源码入口：

```bash
pnpm --filter @mcode/cli dev --help
pnpm --filter @mcode/cli dev

# 构建 CLI 及其 workspace 依赖
pnpm --filter @mcode/cli... build
node apps/mcode-cli/packages/cli/dist/mcode.cjs --help
```

这个入口直接运行 Agent CLI，不经过发行包的 `--web` 分流。开发 Web 用 `pnpm dev:web`；验证统一的 `mcode` 命令，用下方解压后的 `bin/mcode.mjs`。

### UI Plugin 开发

参见 [UI Plugin：能力、API 与调试](UI_PLUGIN.md)，从 Excalidraw 的画布协作示例开始，了解插件安装更新、页面 API 和宿主联调入口。

**向 `mcode-plugins` 提交插件 PR 时，必须在 PR 模板中声明是否为 UI Plugin，并填写插件名称。** 判断标准见[提交 PR 时声明插件类型](UI_PLUGIN.md#提交-pr-时声明插件类型)。

## 配置

根目录 [.env.example](.env.example) 提供服务地址与构建配置示例，可按需复制到 `.env`，本地覆盖放入 `.env.local`。Desktop 的开发环境通过 `dev:desktop:test` / `dev:desktop:prod` 选择。

| 配置                                 | 用途                                             |
| ------------------------------------ | ------------------------------------------------ |
| `MCODE_DATA_BASE_DIR`                | 应用数据基目录，数据写入其下的 `.mcode/`         |
| `MCODE_SERVER_WORKSPACE`             | Web 后端的工作区路径                             |
| `MCODE_BUILTIN_PROVIDER_CONFIG_FILE` | 本地 Provider 配置文件路径；未设置时使用内置配置 |
| `MCODE_DIST_BASE_URL`                | 命令行安装脚本使用的下载根地址                   |
| `MCODE_WEB_TOKEN`                    | `mcode --web` 固定访问令牌                       |
| `MCODE_SERVER_ALLOWED_ORIGINS`       | Web 服务额外允许的浏览器 WebSocket Origin（逗号分隔） |

运行时变量可在启动命令的环境中显式设置。随客户端发布的默认配置见 [config/README.md](config/README.md)。

## 打包

第三方声明生成、发行校验流程及声明在发行物中的位置见 [third-party/README.md](third-party/README.md)。

### 桌面版

```bash
pnpm bundle:desktop

# 指定目标平台与 CPU 架构
pnpm bundle:desktop -- --os win --arch x64

pnpm bundle:desktop -- --help
```

默认目标为 macOS arm64，默认输出目录为 `packages/desktop/dist/`。`--os` 支持 `mac`、`win`、`linux`，`--arch` 支持 `x64`、`arm64`；实际打包与签名需要目标平台对应的工具和配置。

安装：双击打开产物 DMG，将 Mcode 拖入"应用程序"。本地构建未签名，首次打开若被 macOS 拦截，执行：

```bash
sudo xattr -rd com.apple.quarantine /Applications/Mcode.app
```

### Mcode 命令行版

构建入口为 `pnpm build:mcode`。脚本会依次构建 CLI/TUI、后端和 Web，收集 TUI 的原生库、worker 与运行时依赖，再组装发行包；运行发行包仍需要 Node.js，版本以 `mise.toml` 为准。

`install.sh` 默认从本仓库最新 GitHub Release 下载（`https://github.com/MAXHONG/mcode/releases/latest/download/`）。自托管时设置 `MCODE_DIST_BASE_URL`（可放在 `.env`、`.env.local` 或环境变量中）或传入 `--base-url`：

```bash
pnpm build:mcode

# 自托管下载地址（占位示例）
pnpm build:mcode --base-url https://downloads.example.com/mcode/

# 仅重新组包，复用已有的 Agent、后端和 Web 构建产物
pnpm build:mcode --skip-build

# 查看版本、输出目录等可选参数
pnpm build:mcode --help
```

默认版本取根目录 `package.json`，输出目录为 `dist/mcode/`：

- `releases/<version>/mcode-<version>.tar.gz`：运行包。
- `releases/<version>/sha256.txt`：校验摘要。
- `latest.json`、`install.sh`：版本索引和安装脚本（自托管布局）。
- `github-release/`：扁平的 Release 资产（运行包、`latest.json`、`install.sh`），发布工作流直接上传。

完整目录可上传到配置的下载根地址。安装脚本从该地址下载运行包并按 `latest.json` 校验 SHA-256，要求 Node.js ≥ 24，默认安装到 `~/.mcode/runtime`，并在 `~/.local/bin` 创建 `mcode` 命令。安装目录可通过 `MCODE_DIST_HOME` 修改，命令目录可通过 `MCODE_DIST_BIN_DIR` 修改；离线安装用 `MCODE_DIST_ARCHIVE=<tar.gz 路径>`（可配合 `MCODE_DIST_SHA256`）。

旧 Lite 用户需要改用上述构建命令、环境变量和新的安装脚本。新安装不会删除旧 Lite 目录，也不会迁移或删除已有会话数据。

本地调试打包产物时，可直接解压运行，无需上传或安装：

```bash
mcode_version=$(node -p "require('./dist/mcode/latest.json').version")
mkdir -p dist/mcode/debug
tar -xzf "dist/mcode/releases/$mcode_version/mcode-$mcode_version.tar.gz" \
  -C dist/mcode/debug
# 默认启动 TUI
node dist/mcode/debug/mcode/bin/mcode.mjs

# 启动 Web
node dist/mcode/debug/mcode/bin/mcode.mjs --web \
  --workspace "$PWD" --port 3030 --no-open

# 发行包冒烟测试（仓库外解压，验证 TUI、Web、令牌与 WebSocket）
node scripts/mcode-distribution-smoke.mjs "dist/mcode/releases/$mcode_version/mcode-$mcode_version.tar.gz"
```

浏览器打开终端打印的 `http://127.0.0.1:3030/?token=...`，即可验证同一后端服务托管 Web 页面和 Agent 的完整链路。该端口需要空闲；如正在运行 `pnpm dev:web`，可改用其他 `--port`。

## 仓库结构

| 目录                                                 | 职责                                       |
| ---------------------------------------------------- | ------------------------------------------ |
| `packages/desktop`                                   | Electron Main、Host、Renderer 与桌面打包   |
| `packages/web`                                       | Web 客户端                                 |
| `packages/server`                                    | HTTP / WebSocket 服务与远程连接            |
| `packages/mcode-server-cli`                          | 独立 Server 启动与进程管理                 |
| `packages/ui`                                        | 共享 React 组件、hooks 与 Zustand 状态     |
| `packages/services`                                  | 业务服务与持久化                           |
| `packages/shared`、`packages/rpc`、`packages/client` | 共享协议和类型、RPC 框架、Agent 客户端 SDK |
| `packages/provider`、`packages/provider-node`        | Provider 公共能力与 Node 实现              |
| `apps/mcode-cli`                                     | Agent CLI、TUI、运行时与工具               |
| `scripts`、`config`、`third-party`                   | 构建维护脚本、内置配置与第三方声明材料     |
| `deploy/linux`                                       | 无界面 Linux 部署：systemd 服务、配置模板  |

## 项目声明

功能与优惠范围、维护规则、执行与数据风险，以及许可和第三方版权说明，详见 [NOTICE.md](NOTICE.md)。
