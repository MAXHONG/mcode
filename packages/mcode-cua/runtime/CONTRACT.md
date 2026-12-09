# mcode-cua-runtime

承载 `@mcode/mcode-cua` 的跨平台原生 Rust 守护进程客户端（`daemon-client.js`）与无障碍树增量 Diff 渲染器（`tree-diff.js`）。

不变量：

- 守护进程请求在客户端内部严格串行化，防止并发键鼠事件交错；
- 二进制解析按 `MCODE_CUA_DAEMON_BIN` → `process.resourcesPath/cua-daemon` → `packages/mcode-cua/bin/<platform>-<arch>` → `packages/mcode-cua/native/target/release` 降序查找，缺失时由调用方平滑降级；
- `renderTreeOrDelta` 在窗口切换、传入 `disableDiffing: true` 或变动率超过 65% 时必须返回全量树，绝不让模型复用过期索引。
