import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../ci/release-notes.mjs", import.meta.url));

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
