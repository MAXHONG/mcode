# Computer Use producer 检测

## 规则

Computer Use 的真实实现来自 workspace 包 `@mcode/mcode-cua`（producer）。开源导出用 `packages/mcode-cua`
占位包替换它，占位包在 `package.json` 声明 `mcodeCuaPlaceholder: true`，所有能力 fail-closed。

占位包保留公共 `build` 和 `tsconfig.json` 入口，构建只检查随包类型声明。
日志回调的 traceId 与参数类型和真实 producer 一致，使公共调用方无需按发行版本分支。
根单测引用的 `vitest.config.ts` 也必须存在，运行占位执行入口和 broker 的不可用契约测试。

开发、构建与打包中只服务于真实 Computer Use 的步骤，必须先检测到真实 producer 才执行；
检测不到时跳过，不能让开源树的入口因为缺少私有产物而失败：

| 步骤                                                                   | 位置                                                  |
| ---------------------------------------------------------------------- | ----------------------------------------------------- |
| 开发启动构建 macOS Helper、注入 Helper 环境变量                        | `scripts/dev-desktop-env.mjs`                         |
| 开发态暂存 Computer Use 插件的原生依赖（Sharp）                        | `scripts/stage-dev-cua-plugin-runtime.mjs`            |
| Windows 运行时资源准备 `prepare:windows-cua-helper`                    | `packages/desktop/scripts/prepare-runtime-assets.mjs` |
| 打包附带 macOS Helper、Windows Helper 资源，打包后的 Helper 校验与定稿 | `packages/desktop/electron-builder.config.js`         |

Sharp 的暂存与校验仍以“producer 是否声明 Sharp 依赖”为准（`isSharpRequiredByComputerUse`），
与本检测一致：真实 producer 声明 Sharp，占位包不声明。

## 所有者与接口

- 唯一判定：`packages/desktop/scripts/computer-use-producer.mjs` 的 `readComputerUseProducer` /
  `isRealComputerUseProducerInstalled`。从桌面包目录向上查找最近一次安装的 `@mcode/mcode-cua`，
  读取清单的 `mcodeCuaPlaceholder` 字段。
- 构建配置同步求值，判定只做一次小文件同步读取。

## 运行时 producer 识别（Agent spawn env）

上面的清单字段只回答“是否为占位包”，决定的是构建 / 打包步骤。Agent 进程以何种传输接入 Computer Use
由运行时决定：开源 producer（`packages/mcode-cua`，内置原生 Rust daemon，进程内执行）从
`broker-ports.js` 导出 `MCODE_CUA_PRODUCER_RUNTIME = "in-process-native-daemon"`；闭源真实 producer
不导出该标记。

- 唯一判定：`packages/services/src/cua-permission-broker/stableCuaTransport.ts` 的
  `isOpenSourceCuaProducer`（以命名空间导入读取标记，缺失视为真实 producer）。
- 消费方：`resolveCuaAgentSpawnEnv` 据此为开源 producer 在所有平台注入进程内哨兵 broker 与随机 authority，
  真实 producer 在 darwin / win32 保持原有 broker socket 行为；设置页的权限状态与“重启 Helper”
  也按该判定走开源 daemon 健康检查 / 重置分支。规则详见
  `docs/cua/2026-12-09-native-rust-cua-engine-spec.md` §5.1–5.2。
- 修复背景（v4.2.1）：旧实现只按平台注入 broker socket，开源 `createComputerUseRuntime` 忽略
  `brokerSocketPath`，macOS 上偶然可用，Linux 则因未注入 authority 被判为不可用。

## 验收

1. 闭源（真实 producer）：上述步骤行为不变。
2. 占位包：`pnpm dev:desktop` 的准备脚本可加载，开发态插件运行时暂存返回空，Windows 不准备 Helper，
   打包不附带也不校验 Helper。
3. 单测：`packages/desktop/test/placeholderProducerDetection.test.ts` 覆盖真实、占位、未安装三种情况与暂存跳过。
4. 运行时识别：`packages/services/test/cuaAgentSpawnEnv.test.ts` 覆盖开源 / 真实 producer 在三平台、
   desktopLocal 与否的 spawn env 决策。
