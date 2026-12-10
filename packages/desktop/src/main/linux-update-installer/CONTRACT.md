# desktop-linux-update-installer

Linux 桌面更新「先安装、校验，再退出重启」（spec：`docs/desktop/linux-update-install-first.md`）。由 `autoUpdater.quitAndInstallUpdate()` 在 Linux 打包态调用，替代 electron-updater 在退出阶段同步执行的 `DebUpdater` / `RpmUpdater` / `PacmanUpdater` / `AppImageUpdater` 安装。

不变量：

- 安装发生在退出准备之前；失败不得产生任何退出、清理 Host/Agent 或 relaunch 副作用，已下载包保留可重试。
- 系统包成功与否只由包管理器查询到的「已完整安装版本 == 下载包版本」裁决，不以命令退出码为准；不执行 `apt-get -f` 兜底。
- 以 root 执行的脚本文本固定，安装包路径只作为位置参数传入；`pkexec --disable-internal-agent`，无图形授权程序时立即失败。
- 当前进程 `NoNewPrivs=1` 时不尝试提权，返回 `restart-required`。
- 重启不使用 `app.relaunch()`：`buildLinuxRelaunchCommand` 生成等待旧 PID 退出后 `exec` 新版本的 `/bin/sh` 命令，由主进程 detached spawn；只透传影响启动成败的 Chromium 开关，剥离指向旧 AppImage 挂载点的环境变量。
- AppImage 先写同目录临时文件、`chmod 755`、`rename` 原子替换；文件名含版本号时新文件用新版本文件名并删除旧文件，否则原地覆盖。
