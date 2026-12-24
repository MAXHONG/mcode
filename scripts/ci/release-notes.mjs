#!/usr/bin/env node
// 每版的更新内容写在 docs/releases/v<版本>.md，这里生成 GitHub Release 说明和更新按钮上显示的要点。
//   node scripts/ci/release-notes.mjs check                         当前版本必须有说明，并打印要点（PR checks 用）
//   node scripts/ci/release-notes.mjs render <版本> [--incomplete]   输出完整的 Release 说明，补上下载与安装部分
//   node scripts/ci/release-notes.mjs attach <版本> <发布目录>       把要点写进更新清单，必须在签名之前运行
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/**
 * 提炼更新按钮上显示的要点（规则见 docs/desktop/update-button-release-notes-hover.md）。
 * 按钮的浮层很小，全文放不下：列表项取开头的加粗句，加粗的不是完整句子时取整条；
 * 正文段落只在以加粗句开头时取那一句。
 */
export function highlights({ version, changes }) {
  // 后面几个字符在 YAML 或正则里也算换行，留在要点里会破坏单行格式。
  const lines = changes.trim().split(/\r\n?|[\n\u0085\u2028\u2029]/);
  const picked = [];
  for (const line of lines) {
    const [, bullet, text] = /^(?:([-*]|\d+\.)\s+)?(.*)$/.exec(line);
    const lead = /^\*\*([^*]*[。！？.!?])\*\*/.exec(text)?.[1];
    if (bullet && text) picked.push(`- ${lead ?? text}`);
    else if (lead) picked.push(`\n${lead}\n`);
  }
  const summary = picked.join("\n").trim() || lines.join("\n");
  return `${summary}\n\n[查看完整说明](${REPO}/releases/tag/v${version})`;
}

/**
 * 把要点写进目录里的 latest*.yml 和 latest.json。可重复执行：补发时取回的旧清单已经带有要点。
 * 清单里的要点必须是单行 JSON 字符串（也是合法的 YAML）：merge-update-manifests.mjs、
 * fix-update-manifests.mjs 和发版工作流都按行处理清单，换行会让说明里的文字被当成清单字段。
 */
export function attach({ version, changes, dir }) {
  const notes = highlights({ version, changes });
  const names = readdirSync(dir).filter((name) => /^latest.*\.yml$|^latest\.json$/.test(name));
  for (const name of names) {
    const path = join(dir, name);
    const text = readFileSync(path, "utf8");
    const found = name.endsWith(".json")
      ? JSON.parse(text).version
      : /^version: (.*)$/m.exec(text)?.[1];
    if (found !== version) throw new Error(`${name} 的版本是 ${found}，不是 ${version}`);
    const next = name.endsWith(".json")
      ? JSON.stringify({ ...JSON.parse(text), releaseNotes: notes }, null, 2)
      : text
          .replace(/^releaseNotes: .*\n/m, "")
          .replace(/^version: .*$/m, (head) => `${head}\nreleaseNotes: ${JSON.stringify(notes)}`);
    writeFileSync(path, next);
  }
  return { names, notes };
}

function main([mode, version, ...rest]) {
  if (mode === "check") {
    const current = JSON.parse(readFileSync("package.json", "utf8")).version;
    const path = notesPath(current);
    const changes = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (!changes.trim()) {
      throw new Error(`缺少 ${path}：改版本号时要同时写好本版更新内容，合并后会自动发布`);
    }
    console.log(`v${current} 的更新按钮上会显示：\n\n${highlights({ version: current, changes })}`);
    return;
  }
  if (!version || !(mode === "render" || (mode === "attach" && rest[0]))) {
    throw new Error(
      "用法：release-notes.mjs check | render <版本> [--incomplete] | attach <版本> <发布目录>",
    );
  }
  const path = notesPath(version);
  const changes = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  if (mode === "attach") {
    if (!changes?.trim()) {
      // 要点只用于展示，缺少时不能拦住发布。
      console.log(`::warning::没有 ${path}，更新按钮上不会显示更新内容。`);
      return;
    }
    const { names, notes } = attach({ version, changes, dir: rest[0] });
    console.log(`已写入 ${names.join(", ")}：\n\n${notes}`);
    return;
  }
  process.stdout.write(render({ version, changes, incomplete: rest.includes("--incomplete") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
