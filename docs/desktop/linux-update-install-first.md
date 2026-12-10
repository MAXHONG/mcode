# Linux 桌面更新：先安装、校验，再退出重启（v4.2.1）

## 背景与根因（2026-12-10 Docker 实测）

用户反馈：Ubuntu 桌面版从 4.0.17 点击「重启以更新」到 4.2.0，重启后仍是旧版本。

在 arm64 ubuntu:24.04 容器（系统 dbus + polkitd，CDP 驱动 `window.zcode.quitAndInstallUpdate()`）中复现：

| 场景                                              | 结果                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------- |
| AppImage（真实 FUSE）                             | 升级成功                                                         |
| deb，授权被拒绝 / 用户取消 / 无 polkit agent      | 静默重启回 4.0.17，界面无提示，ready 状态被清空                  |
| deb，授权允许，但当前进程由 `app.relaunch()` 拉起 | `pkexec must be setuid root`，静默重启回 4.0.17                  |
| deb，授权允许，进程由用户从启动器直接启动         | 成功                                                             |
| deb，`dpkg -i` 失败、`apt-get -f` 成功            | electron-updater 判定成功并重启，实际仍是 4.0.17，无任何错误日志 |

已确认根因：

1. 旧流程顺序是「退出准备（关闭 Host/Agent/远控）→ electron-updater `quitAndInstall()` 同步执行 pkexec」。退出准备不可逆，授权失败只能走 `recoverFromFailedUpdateInstall()` → `app.relaunch()`，用户看到的就是「重启了，但还是旧版」。
2. Electron 的 `app.relaunch()` 由 relauncher 辅助进程拉起新实例，该辅助进程以 `PR_SET_NO_NEW_PRIVS` 启动（Chromium `LaunchProcess` 默认 `allow_new_privs=false`），新实例继承 `NoNewPrivs=1`。此后 pkexec / sudo 必然失败，与密码无关，形成「点更新 → 重启 → 仍旧版」循环，直到用户彻底退出再从启动器打开。升级成功后由 relaunch 拉起的新版本同样带此标志，下一次 deb 更新也会失败。
3. electron-updater 6.8.10 `DebUpdater` 在 `dpkg -i` 失败后执行 `apt-get install -f -y`，后者成功即视为安装成功（误判）。

## 产品规则

- Linux 系统包（deb / rpm / pacman）：**先在应用仍运行时完成安装与校验，成功后才进入退出准备并重启**。安装失败时应用保持运行、Host/Agent/远控不受影响、已下载包保留，更新窗口展示可执行的失败原因与手动安装命令，用户可直接重试。
- Linux AppImage：先在应用仍运行时完成文件替换（新文件写入同目录、校验、原子替换），成功后再进入退出准备，并直接启动新的 AppImage 文件；替换失败（目录不可写等）同样不退出。
- 安装成功后的重启不使用 `app.relaunch()`：由主进程用 `spawn(detached)` 直接拉起新版本可执行文件（系统包 `/opt/Mcode/mcode` 等当前 `process.execPath`，AppImage 为新文件路径），避免 NoNewPrivs 继承到新实例。
- 当前进程已带 `NoNewPrivs=1`（读 `/proc/self/status`）时不尝试 pkexec，直接提示「需要完全退出 Mcode 后从应用菜单重新打开，再点击更新」，并提供手动安装命令。
- 安装成功判定：系统包以包管理器查询到的已安装版本等于目标版本为准（`dpkg-query -W -f='${Version}' <pkg>` / `rpm -q --qf '%{VERSION}' <pkg>` / `pacman -Q <pkg>`），不以命令退出码为准。
- macOS / Windows 流程保持不变（Windows 社区未签名构建的 `shouldVerifyWindowsUpdateSignature()` 门控、macOS 原地更新均保留）。
- 3 分钟检测周期、更新源 `https://mcode.hjh.im/download/latest/` 不变。

## 状态所有者与事件顺序

```text
renderer「重启以更新」──IPC──▶ main autoUpdater.quitAndInstallUpdate()
                                  │ (Linux 打包态)
                                  ├─ installVerification = installing   ──广播──▶ 更新窗口：正在安装…（按钮锁定）
                                  ├─ linuxUpdateInstaller.install(target)
                                  │     ├─ NoNewPrivs=1 ─────────────▶ 失败 restart-required
                                  │     ├─ 系统包: pkexec 一次执行「安装 + 失败不回退」脚本（异步，不阻塞主进程）
                                  │     │     └─ 查询已安装版本 == 目标 ? 成功 : 失败(verification)
                                  │     └─ AppImage: 写临时文件 → chmod → rename 覆盖/新文件 → 成功
                                  │
                                  ├─ 失败 → installVerification = install-failed{reason, manualCommand}
                                  │        ready 包保留，应用继续运行，IPC reject（renderer 释放按钮并 toast）
                                  │
                                  └─ 成功 → onBeforeQuitAndInstall()（退出准备，Host/Agent 清理）
                                           → spawn(detached) 新版本可执行文件 → app.exit(0)
```

`installVerification` 由 main 的 autoUpdater 唯一持有；renderer 只展示。安装中再次点击被 `quitAndInstallState` 拒绝。

## 失败原因映射

| 原因                        | 判定                                                                  | 用户提示                                      |
| --------------------------- | --------------------------------------------------------------------- | --------------------------------------------- |
| `cancelled`                 | pkexec 退出码 126                                                     | 已取消系统授权，可重试                        |
| `not-authorized`            | pkexec 退出码 127 且输出含 `Not authorized`                           | 授权被拒绝：需要管理员账户                    |
| `no-agent`                  | pkexec 不存在，或输出含 `No authentication agent` / `polkit agent`    | 未找到系统授权程序，请用终端手动安装          |
| `restart-required`          | `NoNewPrivs: 1`，或输出含 `must be setuid root` / `no new privileges` | 请完全退出 Mcode 并从应用菜单重新打开后再更新 |
| `package-manager`           | 安装脚本非零退出（锁被占用、依赖冲突）                                | 系统包管理器安装失败，可稍后重试或手动安装    |
| `verification`              | 命令成功但已安装版本 ≠ 目标版本                                       | 安装未生效                                    |
| `appimage-not-writable`     | AppImage 目录不可写                                                   | AppImage 所在目录不可写，请移动到可写目录     |
| `installed-restart-pending` | 安装已成功，但退出被数据迁移/退出确认推迟                             | 新版本已安装，点击重启即可                    |

手动安装命令（下载包已在本机缓存）：deb `sudo apt install <path>`，rpm `sudo dnf install <path>`（无 dnf 时 `sudo rpm -Uvh <path>`），pacman `sudo pacman -U <path>`。

## 验收场景

1. deb 授权取消 → 应用不退出、Host/Agent 仍在、更新窗口显示「已取消系统授权」与手动命令，按钮可重试；再次点击并授权 → 安装、退出、新版本启动。
2. deb 授权成功 → `dpkg-query` 返回目标版本 → 退出准备 → 新版本（`initializing, current version: <target>`）启动，新进程 `NoNewPrivs=0`。
3. 当前进程 `NoNewPrivs=1` → 不执行 pkexec，提示 restart-required。
4. `dpkg -i` 失败 → 不执行 `apt-get -f` 兜底、提示 package-manager，应用不退出。
5. AppImage → 新文件写入同目录、旧文件删除、新 AppImage 启动；目录不可写 → 提示 appimage-not-writable，应用不退出。
6. macOS / Windows 行为不变（既有 autoUpdaterReadyState 工程测试通过）。

验证手段：`packages/desktop/test/autoUpdaterReadyState.test.ts`（工程测试，main 状态机与 IPC 行为）、`packages/desktop/test/linuxUpdateInstaller.test.ts`（工程测试，安装器纯逻辑：命令构造、失败原因映射、版本校验、AppImage 替换）、arm64 ubuntu:24.04 Docker 实机场景（发布前执行，脚本与日志记录在 PR 描述中）。真实 GNOME polkit 密码框与 x64 实机需用户侧验收。
