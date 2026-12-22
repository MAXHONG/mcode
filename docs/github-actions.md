# GitHub Actions：合并前检查与发版稳定性

`docs/desktop-ci-cd.md` 描述的是上游 ZCode 的 GitLab 流水线。Mcode 自己的检查与发版只用 GitHub Actions，规则以本文为准。

## 合并前检查（`ci.yml`）

指向 `main` 的 PR 和 `main` 的每次推送都会自动运行，约 5～10 分钟：

| 检查                              | 内容                                        | 拦住过的发版故障                 |
| --------------------------------- | ------------------------------------------- | -------------------------------- |
| Lint / architecture / typecheck   | `pnpm lint`、变更架构检查、`pnpm typecheck` | —                                |
| Unit tests                        | 工程测试、Gemini 协议请求体测试             | —                                |
| Windows MCP discovery             | Windows 上的 MCP 启动与连接池测试           | —                                |
| Remote-dev server bundles         | 四个平台的远程开发组件                      | —                                |
| CLI / Web bundle smoke test       | `pnpm build:mcode` 并真实启动 TUI / Web     | v3.15.4、v3.15.6、v4.0.0、v4.0.1 |
| Native daemon (linux / win / mac) | 三个系统分别编译 `mcode-cua-daemon`         | v4.0.14                          |
| **PR checks**                     | 汇总，以上全部成功才通过                    | —                                |

最后一列是打完标签才暴露、现在能在合并前发现的问题。

- 分支保护只要求 **PR checks** 一项。增删 job 时同步修改它的 `needs`，不用改仓库设置。
- 等 PR checks 通过再合并，再打版本标签。标签一推送就开始构建并发布，那时才发现问题就只能再发一个版本。
- 安装包不在 PR 上构建。需要测试包时手动运行 `CI (test build)` 并选择平台。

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
