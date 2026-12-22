import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../ci/notarize-submit.mjs", import.meta.url));
const OFFLINE = { exit: 1, stderr: "Error: HTTPError(NSURLErrorDomain Code=-1009 offline)" };

// 用假的 xcrun 依次返回预设结果，并记录每次调用的子命令。
function run({ submit = [{ out: { id: "sub-1" } }], info = [], env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "notary-"));
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ submit, info }));
  writeFileSync(
    join(dir, "xcrun"),
    `#!${process.execPath}
const fs = require("node:fs");
const name = process.argv[3];
const seen = fs.readFileSync(${JSON.stringify(calls)}, "utf8").split("\\n").filter((c) => c === name).length;
fs.appendFileSync(${JSON.stringify(calls)}, name + "\\n");
if (name === "log") { console.log("apple-log-detail"); process.exit(0); }
const steps = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "plan.json"))}, "utf8"))[name];
const step = steps[Math.min(seen, steps.length - 1)];
if (step.stderr) console.error(step.stderr);
if (step.out) console.log(JSON.stringify(step.out));
process.exit(step.exit ?? 0);
`,
  );
  chmodSync(join(dir, "xcrun"), 0o755);
  const result = spawnSync(process.execPath, [script, "Mcode.dmg"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      APPLE_API_KEY: "/tmp/key.p8",
      APPLE_API_KEY_ID: "SECRETKEYID",
      APPLE_API_ISSUER: "SECRETISSUER",
      MCODE_NOTARY_POLL_MS: "1",
      ...env,
    },
  });
  return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n") };
}

test("a network drop while waiting retries the status query without resubmitting", () => {
  const result = run({
    info: [{ out: { status: "In Progress" } }, OFFLINE, OFFLINE, { out: { status: "Accepted" } }],
  });
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(result.calls, ["submit", "info", "info", "info", "info"]);
});

test("a failed upload is submitted again", () => {
  const result = run({
    submit: [OFFLINE, { out: { id: "sub-2" } }],
    info: [{ out: { status: "Accepted" } }],
  });
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(result.calls, ["submit", "submit", "info"]);
});

test("a rejected file fails at once and prints Apple's log", () => {
  const result = run({ info: [{ out: { status: "Invalid" } }] });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /apple-log-detail/);
  assert.match(result.stdout, /::error::.*Invalid/);
  assert.deepEqual(result.calls, ["submit", "info", "log"]);
});

test("a submission that never finishes fails after the timeout", () => {
  const result = run({
    info: [{ out: { status: "In Progress" } }],
    env: { MCODE_NOTARY_TIMEOUT_MS: "300" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Timeout/);
});

test("logs never include the API key id or issuer", () => {
  const result = run({ submit: [{ exit: 1 }] });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /SECRETKEYID|SECRETISSUER/);
});
