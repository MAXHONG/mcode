# GitHub Actions：合并前检查与发版稳定性

`docs/desktop-ci-cd.md` 描述的是上游 ZCode 的 GitLab 流水线。Mcode 自己的检查与发版只用 GitHub Actions，规则以本文为准。

## 合并前检查（`ci.yml`）

指向 `main` 的 PR 和 `main` 的每次推送都会自动运行，约 5～10 分钟：

| 检查                              | 内容                                                                                           | 拦住过的发版故障        |
| --------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------- |
| Lint / architecture / typecheck   | `pnpm lint`（含文件名大小写冲突）、变更架构检查、`pnpm typecheck`                              | v4.6.0                  |
| Unit tests                        | 工程测试、Gemini 协议请求体测试                                                                | —                       |
| Windows MCP discovery             | Windows 上的 MCP 启动与连接池测试                                                              | —                       |
| Connector plugins on 各系统       | 在 Windows、macOS、Linux 上真的装一次、跑一次连接器插件（`scripts/plugins/runtime-smoke.mts`） | —                       |
| Remote-dev server bundles         | 四个平台的远程开发组件                                                                         | —                       |
| CLI / Web bundle smoke test       | `pnpm build:mcode` 并真实启动 TUI / Web                                                        | v3.15.6、v4.0.0、v4.0.1 |
| Native daemon (linux / win / mac) | 三个系统分别编译 `mcode-cua-daemon`                                                            | v4.0.14                 |
| **PR checks**                     | 汇总，以上全部成功才通过                                                                       | —                       |

最后一列是打完标签才暴露、现在能在合并前发现的问题。

- 分支保护只要求 **PR checks** 一项。增删 job 时同步修改它的 `needs`，不用改仓库设置。
- 等 PR checks 通过再合并。改了版本号的 PR 合并后会直接发布，那时才发现问题就只能再发一个版本。
- 安装包不在 PR 上构建。需要测试包时手动运行 `CI (test build)` 并选择平台。

## 自动发布

**合并版本号更新，就等于发布给用户。** 合并后不需要推标签，也不需要点按钮：

```text
PR 改版本号 ─ 合并 ─ main 的 PR checks 通过 ─ auto-release 判断 ─ Release Desktop 构建并发布 ─ 官网切换
```

`ci.yml` 的 `auto-release` 只在 `main` 的推送上运行，以下条件全部满足才启动发布（`scripts/ci/auto-release.mjs`）：

- 该提交的检查全部通过，并且仍是 `main` 的最新提交。`main` 已经前进时，由后面的提交触发；
- `package.json` 是正式版本号（`x.y.z`），比最新的 Release 新，并且没有同名标签；
- 有发布说明 `docs/releases/v<版本>.md`。

其他合并不改版本号，因此不会发布。发布进行中又有合并时，第二次发布会排队，开始构建前再确认一次，版本已发布就直接结束，不会重复发。

- **合并 4.8.0 的版本号之前**：先完成[插件市场的第一次发布](plugins/connector-marketplace-publishing.md#第一次发布)，直到 `node scripts/plugins/probe.mjs` 显示“插件市场正常”。这是第一个带默认插件市场的版本，市场还没有发布时，用户更新后会看到读不到的市场。
- **发布说明**：`docs/releases/v<版本>.md` 只写本版更新内容。下载表格和安装方法由 `scripts/ci/release-notes.mjs` 统一补上。缺少这个文件时 PR checks 不通过。每条开头的加粗句会显示在客户端的更新按钮上，单独看也要能看懂；`release-notes.mjs check` 会打印按钮上显示的内容（规则见 [更新按钮上的说明](desktop/update-button-release-notes-hover.md)）。
- **没有发布成功**：在失败的运行里点 “Re-run failed jobs”。Release 还没建立时，下一次合并到 `main` 也会再次触发。
- **预发布版本**（如 `4.4.0-beta.1`）不自动发布，手动运行 Release Desktop，填写 `tag` 并勾选 `prerelease`。
- **暂停自动发布**：删除或停用 `ci.yml` 的 `auto-release` job，手动入口不受影响。

## 插件市场（`publish-plugins.yml`）

连接器插件单独发布，只能在 `main` 上手动运行，默认只演练，步骤见[发布连接器插件市场](plugins/connector-marketplace-publishing.md)。

- 合并前在 CLI / Web bundle smoke test 里构建并检查 `connector-plugins/`，不需要密钥。
- 应用发版前会检查一次线上市场（`scripts/plugins/probe.mjs`），有问题只给出警告，不影响发版。第一次例外：必须先发布市场，再发布应用。

## 依赖安装必须串行（`.npmrc` 的 `child-concurrency=1`）

2026-11-27 至 12-14 的发版中，依赖安装阶段的随机失败是最主要的失败原因，报错固定为：

```text
ERR_PNPM_ENOENT  ENOENT: no such file or directory,
rename 'node_modules/tsup/node_modules/_tmp_…' -> 'node_modules/tsup/node_modules/esbuild'
```

根因是 pnpm 10 的竞态（[pnpm#13627](https://github.com/pnpm/pnpm/issues/13627)），需要同时满足两个条件，本仓库都满足：

1. `node-linker=hoisted`：`esbuild` 在一处构建后，由工作线程复制到其余 4 处，目标用的是**相对路径**；
2. `patchedDependencies`：主线程打补丁时调用 `process.chdir()`，而工作目录是整个进程共享的。

```text
主线程    chdir(包 A) ── 打补丁 ── chdir(项目根)
工作线程        └─ 复制 esbuild 到相对路径 → 落到包 A 目录下 → 找不到文件
```

它有两种表现：安装直接报错；或者安装“成功”但 `esbuild` 缺文件，到构建时才报 `Cannot find module …/esbuild/lib/main.js`（v4.3.0 的 macOS arm64）。所以只在安装失败时重试是不够的。

`child-concurrency=1` 让“打补丁”和“构建并复制”逐个进行，两者不再重叠，安装约慢几秒。升级到已修复该问题的 pnpm 版本并验证之前，不要删除它。

## 发版失败时怎么处理

1. **先重跑**：在失败的 Release Desktop 运行里点 “Re-run failed jobs”。只重建失败的平台，成功后自动补齐 Release 并切换官网版本。
2. 运行已过期、或需要换平台时，再用 `platforms` 输入补发，步骤见 [macOS 签名与公证](macos-signing.md#公证耗时与补发)。
3. **已经有更新的版本时，不要补发旧版本。** v4.3.0 及更早标签里的工作流会在补发成功后把官网当前版本切换成那个旧版本。之后的版本带有保护：官网当前版本更新时只上传、不切换。

苹果公证由 `scripts/ci/notarize-submit.mjs` 提交并轮询结果，等待期间断网只重试查询（v4.0.0、v4.0.7 的 mac-x64 曾因断网一次而失败）。
