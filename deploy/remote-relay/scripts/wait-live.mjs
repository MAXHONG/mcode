// 部署后等线上全部切到本次构建的页面：Cloudflare 各节点切换有先后（实测约 1～2 分钟），
// 期间新旧页面混着出现，立刻跑线上测试会误报失败。连续 20 次都拿到新页面才算完成。
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ORIGIN = process.env.PAGE_ORIGIN ?? "https://remote.hjh.im";
const TIMEOUT_MS = Number(process.env.WAIT_LIVE_TIMEOUT_MS ?? 5 * 60_000);
const REQUIRED_STREAK = 20;
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/remote/v4");

function entryOf(html) {
  return /<script[^>]+src="(\/remote\/v4\/assets\/index-[^"]+\.js)"/.exec(html)?.[1];
}

const targets = [
  { appVersion: "4.0.0", file: "index.html" },
  { appVersion: "3.15.1", file: "legacy-v3.html" },
].map(({ appVersion, file }) => {
  const entry = entryOf(readFileSync(resolve(dist, file), "utf8"));
  if (!entry) throw new Error(`${file} 缺少入口脚本`);
  return { url: `${ORIGIN}/remote/v4?app_version=${appVersion}`, entry };
});

async function isLive({ url, entry }) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return entryOf(await response.text()) === entry;
  } catch {
    return false;
  }
}

const startedAt = Date.now();
let streak = 0;
while (streak < REQUIRED_STREAK) {
  if (Date.now() - startedAt > TIMEOUT_MS) {
    throw new Error(`等待 ${TIMEOUT_MS / 1000} 秒后线上仍有旧页面：${ORIGIN}`);
  }
  const live = (await Promise.all(targets.map(isLive))).every(Boolean);
  streak = live ? streak + 1 : 0;
  await sleep(live ? 500 : 3_000);
}
console.log(`[remote-relay] 线上已全部切换（${Math.round((Date.now() - startedAt) / 1000)} 秒）`);
