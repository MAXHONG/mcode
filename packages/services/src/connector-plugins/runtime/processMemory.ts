import { readFile, writeFile } from "node:fs/promises";
import { readPs } from "./processIdentity.js";

/** Linux 上内存用完时系统最先结束分数最高的，这是最高分。 */
const FIRST_TO_KILL = "1000";
const KB = 1024;

/** 系统的内存用完时先结束它，而不是 Mcode。只有 Linux 有这个设置。 */
export async function sacrificeFirst(pid: number): Promise<void> {
  if (process.platform === "linux") await writeFile(`/proc/${pid}/oom_score_adj`, FIRST_TO_KILL);
}

/**
 * 每隔一段时间看一次它实际占用的内存，超过上限时通知一次。V8 的上限只管 JavaScript 的堆，
 * Buffer 这样的不算在内。Windows 上没有便宜的办法从外面看，由它自己看，见 childProcess.ts。
 */
export function watchMemory(
  pid: number,
  { limitBytes, everyMs }: { limitBytes: number; everyMs: number },
  onExceeded: () => void,
): () => void {
  if (process.platform === "win32") return () => undefined;
  let stopped = false;
  let timer: NodeJS.Timeout;
  const schedule = () => {
    timer = setTimeout(check, everyMs);
    timer.unref();
  };
  const check = async () => {
    // 这一次读不到（多半是正在退出）就等下一次。
    const used = await readMemory(pid).catch(() => 0);
    if (stopped) return;
    if (used > limitBytes) return onExceeded();
    schedule();
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

async function readMemory(pid: number): Promise<number> {
  if (process.platform === "darwin") return Number(await readPs(pid, "rss=")) * KB;
  const status = await readFile(`/proc/${pid}/status`, "utf8");
  // 被换到磁盘上的也是它占的。
  return (field(status, "VmRSS") + field(status, "VmSwap")) * KB;
}

function field(status: string, name: string): number {
  return Number(new RegExp(String.raw`^${name}:\s+(\d+) kB$`, "mu").exec(status)?.[1] ?? 0);
}
