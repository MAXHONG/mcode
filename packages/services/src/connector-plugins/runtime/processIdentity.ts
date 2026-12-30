import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

/** 查一个进程只要几毫秒；系统卡住时不等。 */
const PS_TIMEOUT_MS = 3_000;
const run = promisify(execFile);

/** 没有这个进程时：读 /proc 报前两种，ps 以 1 退出。 */
const NOT_FOUND: ReadonlySet<unknown> = new Set(["ENOENT", "ESRCH", 1]);

/**
 * 进程是什么时候开始的。编号会被系统重复使用，两样都对得上才是同一个进程。进程不在，或者这个系统
 * 不用查时为 null；没查成时抛错，不能当作不在。
 */
export async function readStartedAt(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") return await readFromProc(pid);
    if (process.platform === "darwin") return (await readPs(pid, "lstart=")) || null;
    return null;
  } catch (error) {
    if (NOT_FOUND.has((error as { code?: unknown }).code)) return null;
    throw error;
  }
}

/** 只用于 macOS。 */
export async function readPs(pid: number, column: string): Promise<string> {
  const { stdout } = await run("/bin/ps", ["-o", column, "-p", String(pid)], {
    timeout: PS_TIMEOUT_MS,
    // 时间的写法跟着语言和时区变，两次要写成一样才能比。
    env: { LC_ALL: "C", TZ: "UTC" },
  });
  return stdout.trim();
}

/** 第 22 项是开机以后多久启动的，因此要和这一次开机的编号一起看。 */
async function readFromProc(pid: number): Promise<string | null> {
  const [stat, boot] = await Promise.all([
    readFile(`/proc/${pid}/stat`, "utf8"),
    readFile("/proc/sys/kernel/random/boot_id", "utf8"),
  ]);
  // 第 2 项是程序名，里面可能有空格和括号，从最后一个括号之后数：第一个是第 3 项。
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const [state] = fields;
  const ticks = fields[19];
  // 已经结束、等着收走的不算还在。
  return ticks && state !== "Z" && state !== "X" ? `${boot.trim()}:${ticks}` : null;
}
