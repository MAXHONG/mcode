import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { attach, highlights } from "../ci/release-notes.mjs";

const script = fileURLToPath(new URL("../ci/release-notes.mjs", import.meta.url));
const link = "[查看完整说明](https://github.com/MAXHONG/mcode/releases/tag/v4.3.2)";

function run(args, notes) {
  const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "4.3.2" }));
  mkdirSync(join(dir, "docs/releases"), { recursive: true });
  if (notes !== undefined) writeFileSync(join(dir, "docs/releases/v4.3.2.md"), notes);
  return spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
}

test("check requires non-empty notes for the current version", () => {
  assert.equal(run(["check"], "- change\n").status, 0);
  for (const notes of [undefined, " \n"]) {
    const result = run(["check"], notes);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /docs\/releases\/v4\.3\.2\.md/);
  }
});

test("render puts the changes above the download section", () => {
  const { stdout } = run(["render", "4.3.2"], '- fixed `$HOME` && "quotes"\n');
  assert.match(stdout, /## 本版更新\n\n- fixed `\$HOME` && "quotes"\n\n## 桌面版下载/);
  assert.match(stdout, /`Mcode-4\.3\.2-win-arm64\.exe`/);
  assert.doesNotMatch(stdout, /暂缺|undefined/);
});

test("render marks incomplete builds and falls back to the changelog", () => {
  assert.match(run(["render", "4.3.2", "--incomplete"], "- x\n").stdout, /安装包暂缺/);
  assert.match(run(["render", "4.3.0"]).stdout, /## 本版更新\n\n见\[更新记录\]/);
});

test("highlights keep the bold lead sentences and drop the details", () => {
  const changes = `4.3.1 没有发布成功，这一版补齐：

- **新增资料库。** 把公司的 Word 导入侧栏。
- **Electron** 升级到 44。**重要。**
- 修复闪退
  - **子项不显示。** 细节
1. **排序更快。** 细节

**还没有用真实账号验证过。** 本机模拟测过。

规则见[说明](https://example.com)。
`;
  assert.equal(
    highlights({ version: "4.3.2", changes }),
    `- 新增资料库。
- **Electron** 升级到 44。**重要。**
- 修复闪退
- 排序更快。

还没有用真实账号验证过。

${link}`,
  );
  // 没有可提炼的内容时显示全文。
  assert.equal(
    highlights({ version: "4.3.2", changes: "只修复了安装包。\n" }),
    `只修复了安装包。\n\n${link}`,
  );
});

test("attach adds the highlights without disturbing any other manifest field", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-notes-attach-"));
  const yml = `version: 4.3.2
files:
  - url: Mcode-4.3.2-win-x64.exe
    sha512: aGFzaA==
    size: 12
path: Mcode-4.3.2-win-x64.exe
sha512: aGFzaA==
releaseDate: '2026-12-22T00:00:00.000Z'
`;
  const json = { sha256: "a".repeat(64), tarball: "mcode-4.3.2.tar.gz", version: "4.3.2" };
  writeFileSync(join(dir, "latest.yml"), yml);
  writeFileSync(join(dir, "latest.json"), JSON.stringify(json));
  writeFileSync(join(dir, "SHA256SUMS.txt"), "untouched");
  // 说明里出现清单字段、引号、替换符和特殊换行符，都只能是说明里的文字。
  const changes = "- a: \"b\" 'c' # d $& \\n\n- size: 1\u2028sha512: x\u0085y\n- version: 9.9.9\n";
  const { names, notes } = attach({ version: "4.3.2", changes, dir });
  assert.deepEqual(names, ["latest.json", "latest.yml"]);
  assert.match(notes, /version: 9\.9\.9/);
  const first = readFileSync(join(dir, "latest.yml"), "utf8");
  // 去掉说明那一行，其余内容必须逐字不变。
  assert.equal(first.replace(/^releaseNotes: .*\n/m, ""), yml);
  assert.deepEqual(parseYaml(first), { ...parseYaml(yml), releaseNotes: notes });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")), {
    ...json,
    releaseNotes: notes,
  });
  attach({ version: "4.3.2", changes, dir });
  assert.equal(readFileSync(join(dir, "latest.yml"), "utf8"), first);
  assert.throws(() => attach({ version: "4.3.3", changes, dir }), /4\.3\.2，不是 4\.3\.3/);
});

test("a release without notes is published without highlights", () => {
  const result = run(["attach", "4.3.2", "."]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /::warning::/);
});
