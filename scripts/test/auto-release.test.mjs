import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../ci/auto-release.mjs";

const script = fileURLToPath(new URL("../ci/auto-release.mjs", import.meta.url));
const ready = {
  version: "4.3.2",
  commit: "aaa",
  expectedCommit: "aaa",
  tagExists: false,
  latest: "4.3.1",
  hasNotes: true,
};

test("a new version with notes on the current commit is released", () => {
  assert.equal(decide(ready).release, true);
  assert.equal(decide({ ...ready, latest: undefined }).release, true);
  assert.equal(decide({ ...ready, version: "4.10.0", latest: "4.9.9" }).release, true);
});

test("everything else is skipped", () => {
  const cases = {
    "already released": { tagExists: true },
    "main moved on": { expectedCommit: "bbb" },
    "same as latest": { latest: "4.3.2" },
    "version rolled back": { version: "4.3.0" },
    "older with a longer number": { version: "4.9.9", latest: "4.10.0" },
    prerelease: { version: "4.4.0-beta.1" },
    "no notes": { hasNotes: false },
  };
  for (const [name, change] of Object.entries(cases)) {
    assert.equal(decide({ ...ready, ...change }).release, false, name);
  }
});

// 真实运行脚本，用本地服务代替 GitHub API。routes 的值是状态码或 JSON。
async function run(mode, routes, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "auto-release-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "4.3.2" }));
  mkdirSync(join(dir, "docs/releases"), { recursive: true });
  writeFileSync(join(dir, "docs/releases/v4.3.2.md"), "- change\n");
  writeFileSync(join(dir, "output"), "");
  const requests = [];
  const server = createServer((request, response) => {
    const path = request.url.replace("/repos/MAXHONG/mcode/", "");
    requests.push(path);
    const route = routes[path] ?? 404;
    response.writeHead(typeof route === "number" ? route : 200).end(JSON.stringify(route));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const child = spawn(process.execPath, [script, mode], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_REPOSITORY: "MAXHONG/mcode",
        GITHUB_SHA: "aaa",
        GITHUB_OUTPUT: join(dir, "output"),
        GH_TOKEN: "token",
        MCODE_RETRY_DELAY_MS: "1",
        ...env,
      },
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    return { code, requests, output: readFileSync(join(dir, "output"), "utf8") };
  } finally {
    server.close();
  }
}

const unreleased = { "releases/latest": { tag_name: "v4.3.1" }, "commits/main": { sha: "aaa" } };

test("decide releases an unpublished version at the head of main", async () => {
  const result = await run("decide", unreleased);
  assert.deepEqual([result.code, result.output], [0, "release=true\ntag=v4.3.2\n"]);
});

test("decide skips when main has moved on or the tag exists", async () => {
  const moved = await run("decide", { ...unreleased, "commits/main": { sha: "bbb" } });
  assert.match(moved.output, /^release=false/);
  const tagged = await run("decide", { ...unreleased, "git/ref/tags/v4.3.2": { ref: "x" } });
  assert.match(tagged.output, /^release=false/);
});

test("confirm checks the dispatched commit, not the head of main", async () => {
  const same = await run(
    "confirm",
    { ...unreleased, "commits/main": { sha: "bbb" } },
    { EXPECTED_COMMIT: "aaa" },
  );
  assert.match(same.output, /^release=true/);
  assert.ok(!same.requests.includes("commits/main"));
  const other = await run("confirm", unreleased, { EXPECTED_COMMIT: "bbb" });
  assert.match(other.output, /^release=false/);
});

test("an API failure is an error, never a decision", async () => {
  const result = await run("decide", { ...unreleased, "git/ref/tags/v4.3.2": 503 });
  assert.notEqual(result.code, 0);
  assert.equal(result.output, "");
});
