#!/usr/bin/env node
/**
 * 提交一个文件给苹果公证并等到最终结果（Accepted 才算成功）。
 *
 *   node scripts/ci/notarize-submit.mjs <file.dmg>
 *
 * 环境变量：APPLE_API_KEY（.p8 路径）、APPLE_API_KEY_ID、APPLE_API_ISSUER。
 *
 * 修复原因：原来用 `notarytool submit --wait`，它在等待期间只要断一次网就直接退出，
 * v4.0.0、v4.0.7 的 mac-x64 就是这样失败的（NSURLErrorDomain -1009 / -1001），而苹果那边的
 * 公证仍在正常进行。这里把“提交”和“查询结果”分开：查询断网只重试查询，不影响已提交的公证。
 */
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const file = process.argv[2];
const { APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER } = process.env;
if (!file || !APPLE_API_KEY || !APPLE_API_KEY_ID || !APPLE_API_ISSUER) {
  console.error(
    "Usage: APPLE_API_KEY=… APPLE_API_KEY_ID=… APPLE_API_ISSUER=… notarize-submit.mjs <file>",
  );
  process.exit(2);
}

const POLL_MS = Number(process.env.MCODE_NOTARY_POLL_MS ?? 30_000);
const TIMEOUT_MS = Number(process.env.MCODE_NOTARY_TIMEOUT_MS ?? 150 * 60_000);
const SUBMIT_ATTEMPTS = 5;

async function notarytool(...args) {
  const { stdout } = await exec(
    "xcrun",
    [
      "notarytool",
      ...args,
      "--key",
      APPLE_API_KEY,
      "--key-id",
      APPLE_API_KEY_ID,
      "--issuer",
      APPLE_API_ISSUER,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout;
}

// 子进程错误的 message 带有完整命令行（含 Key ID / Issuer），不能写进日志。
const reason = (error) =>
  String(error.stderr || error.stdout || (error.cmd ? `exit ${error.code}` : error.message))
    .trim()
    .slice(0, 400);

async function submit() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const { id } = JSON.parse(await notarytool("submit", file, "--output-format", "json"));
      if (!id) throw new Error("notarytool submit 没有返回提交 ID");
      return id;
    } catch (error) {
      console.log(`提交公证第 ${attempt} 次失败：${reason(error)}`);
      if (attempt >= SUBMIT_ATTEMPTS) throw new Error("连续提交公证失败", { cause: error });
      await sleep(attempt * POLL_MS);
    }
  }
}

async function waitForResult(id) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const { status } = JSON.parse(await notarytool("info", id, "--output-format", "json"));
      if (status && status !== "In Progress") return status;
    } catch (error) {
      console.log(`查询公证状态失败，稍后重试：${reason(error)}`);
    }
    await sleep(POLL_MS);
  }
  return "Timeout";
}

try {
  console.log(`Notarizing ${file}`);
  const id = await submit();
  console.log(`Submission ID: ${id}`);
  const status = await waitForResult(id);
  if (status !== "Accepted") {
    if (status !== "Timeout") {
      console.log(await notarytool("log", id).catch((error) => reason(error)));
    }
    throw new Error(`${file} 公证失败：${status}（提交 ID ${id}）`);
  }
  console.log(`Accepted: ${file}`);
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exit(1);
}
