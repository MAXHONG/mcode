#!/usr/bin/env node
// GitHub Release 说明：每版的更新内容写在 docs/releases/v<版本>.md，下载与安装部分由这里统一补上。
//   node scripts/ci/release-notes.mjs check                         当前版本必须有说明（PR checks 用）
//   node scripts/ci/release-notes.mjs render <版本> [--incomplete]   输出完整说明
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/MAXHONG/mcode";

export const notesPath = (version) => `docs/releases/v${version}.md`;

export function render({ version, changes, incomplete = false }) {
  const blob = `${REPO}/blob/v${version}`;
  const warning = incomplete
    ? "> 注意：本次有平台构建失败（常见原因是苹果公证排队超时），对应安装包暂缺，补齐后会追加到本 Release。\n\n"
    : "";
  return `Mcode v${version} 是基于 ZCode 的非官方社区版本，保留 Z.ai 和 BigModel 登录。

${warning}## 本版更新

${changes?.trim() || `见[更新记录](${blob}/README.md#更新)。`}

## 桌面版下载

| 平台 | 安装包 |
| --- | --- |
| macOS Apple 芯片 | \`Mcode-${version}-mac-arm64.dmg\` |
| macOS Intel | \`Mcode-${version}-mac-x64.dmg\` |
| Windows x64 | \`Mcode-${version}-win-x64.exe\` |
| Windows ARM64 | \`Mcode-${version}-win-arm64.exe\` |
| Linux x64 / ARM64 | Debian 或 Ubuntu 选 \`.deb\`，Fedora 或 RHEL 选 \`.rpm\`，Arch 选 \`.pkg.tar.zst\`，也提供 AppImage |

macOS 安装包使用 Developer ID 签名并经过苹果公证。Windows 安装包未签名，SmartScreen 提示时选择“更多信息 → 仍要运行”。下载后可对照 \`SHA256SUMS.txt\` 校验。

## 命令行和 Web

\`mcode-${version}.tar.gz\` 包含终端界面、Web 和 Agent，需要 Node.js 24 或更高版本。

- 首次安装：\`curl -fsSL https://mcode.hjh.im/install.sh | sh\`，部署方法见[无界面 Linux 部署说明](${blob}/docs/linux-headless-web.md)。
- 已安装：运行 \`mcode update\` 后重启 Web 服务，或在网页的更新弹窗里直接升级。

桌面客户端通过[官网](https://mcode.hjh.im)检查更新。完整变更见[更新记录](${blob}/README.md#更新)。
`;
}

function main([mode, version, ...flags]) {
  if (mode === "check") {
    const current = JSON.parse(readFileSync("package.json", "utf8")).version;
    const path = notesPath(current);
    if (!existsSync(path) || !readFileSync(path, "utf8").trim()) {
      throw new Error(`缺少 ${path}：改版本号时要同时写好本版更新内容，合并后会自动发布`);
    }
    return;
  }
  if (mode !== "render" || !version)
    throw new Error("用法：release-notes.mjs check | render <版本> [--incomplete]");
  const path = notesPath(version);
  const changes = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  process.stdout.write(render({ version, changes, incomplete: flags.includes("--incomplete") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
