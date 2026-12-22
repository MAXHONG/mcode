#!/usr/bin/env node
// 判断 main 上的提交要不要自动发布，规则见 docs/github-actions.md「自动发布」。
//   node scripts/ci/auto-release.mjs decide   PR checks 通过后运行：值得发布才启动 release-desktop.yml
//   node scripts/ci/auto-release.mjs confirm  发布工作流开始构建前复核：排队期间可能已经有人发布过
// 结果写入 GITHUB_OUTPUT：release=true|false、tag=v<版本>。查询失败时直接报错，不猜测。
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { notesPath } from "./release-notes.mjs";

const STABLE = /^\d+\.\d+\.\d+$/;

function isNewer(version, than) {
  const [a, b] = [version, than].map((v) => v.split(".").map(Number));
  const i = a.findIndex((n, index) => n !== b[index]);
  return i !== -1 && a[i] > b[i];
}

/** expectedCommit：decide 时是 main 的最新提交；confirm 时是启动发布的提交，排队期间 main 前进不影响它。 */
export function decide({ version, commit, expectedCommit, tagExists, latest, hasNotes }) {
  const skip = (reason) => ({ release: false, reason });
  if (!STABLE.test(version))
    return skip(`${version} 不是正式版本号，预发布版本请手动运行 Release Desktop`);
  if (commit !== expectedCommit)
    return skip(`${commit} 已不是要发布的提交（${expectedCommit}），由后面的提交触发`);
  if (tagExists) return skip(`v${version} 已经发布过`);
  if (latest && !isNewer(version, latest)) return skip(`v${version} 不比当前最新的 v${latest} 新`);
  if (!hasNotes) return skip(`缺少发布说明 ${notesPath(version)}`);
  return { release: true, reason: `v${version} 还没有发布` };
}

/** 返回 JSON；404 返回 null；其他失败重试后抛出。 */
async function github(path) {
  const url = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${process.env.GITHUB_REPOSITORY}/${path}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${process.env.GH_TOKEN}`,
  };
  for (let attempt = 1; ; attempt += 1) {
    let failure;
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return await response.json();
      if (response.status === 404) return null;
      failure = `HTTP ${response.status}`;
    } catch (error) {
      failure = error.message;
    }
    if (attempt === 4) throw new Error(`查询 ${path} 失败：${failure}`);
    await sleep(Number(process.env.MCODE_RETRY_DELAY_MS ?? 5000) * attempt);
  }
}

async function main(mode) {
  if (mode !== "decide" && mode !== "confirm")
    throw new Error("用法：auto-release.mjs decide|confirm");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const [tag, latest, head] = await Promise.all([
    github(`git/ref/tags/v${version}`),
    github("releases/latest"),
    mode === "decide" ? github("commits/main") : { sha: process.env.EXPECTED_COMMIT },
  ]);
  const result = decide({
    version,
    commit: process.env.GITHUB_SHA,
    expectedCommit: head?.sha,
    tagExists: tag !== null,
    latest: latest?.tag_name.replace(/^v/, ""),
    hasNotes: existsSync(notesPath(version)),
  });
  console.log(`::notice::${result.release ? "自动发布" : "不自动发布"}：${result.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `release=${result.release}\ntag=v${version}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2]);
