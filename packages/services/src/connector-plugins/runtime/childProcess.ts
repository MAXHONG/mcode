import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError } from "@mcode/shared";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "#src/process/processTreeTerminator.js";
import { MAX_MEMORY_MB } from "./limits.js";

/** 只限制 JavaScript 的堆；连接器在堆外申请的内存不受它约束，另外看着，见 processMemory.ts。 */
const MAX_HEAP_MB = 256;
/** Windows 上它发现自己占的内存超过上限时，用这个代码退出。 */
export const MEMORY_EXIT_CODE = 86;
const SELF_CHECK_MS = 1_000;
/** 收到结束信号后再等这么久，还在就强制结束。 */
const FORCE_AFTER_MS = 200;
const WAIT_AFTER_FORCE_MS = 500;
const TASKKILL_MS = 600;

/**
 * 在连接器的代码之前运行，拿掉 --permission 管不到的入口：给别的进程发信号（结束 Mcode、打开它的
 * 调试端口），以及 Electron 自带的原生绑定（能打开文件和启动程序）。
 * Electron 不理会 --disable-sigusr1，要接管这个信号，别的程序才不能打开它的调试端口读到令牌。
 * Mcode 突然被结束时标准输入会关闭，这时也跟着退出，不依赖连接器自己处理；它正忙得停不下来时轮不到
 * 这一句，由 processLedger.ts 收拾。
 */
const BOOTSTRAP = `
for (const name of ["kill", "_kill", "_debugProcess", "_debugEnd", "_linkedBinding"]) delete process[name];
process.on("SIGUSR1", () => undefined);
process.stdin.once("end", () => process.exit());
`;

/** 用不着别的程序就能看。它一直忙着时轮不到这个定时器，那时没有回应，过一会儿也会被结束。 */
const MEMORY_SELF_CHECK = `
{
  const { exit, memoryUsage } = process;
  const check = () => memoryUsage.rss() > ${MAX_MEMORY_MB * 1024 * 1024} && exit.call(process, ${MEMORY_EXIT_CODE});
  setInterval(check, ${SELF_CHECK_MS}).unref();
}
`;

/** Node 25 起 --permission 默认也禁止联网，连接器就什么都做不了。 */
const NETWORK_FLAGS = process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : [];

/** 语言设置照搬；其余变量一概不继承，里面可能有 Mcode 自己的凭据。 */
const LOCALE_VARIABLES = ["LANG", "LC_ALL", "LC_CTYPE"] as const;
const PROXY_VARIABLES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
] as const;
const NETWORK_VARIABLES = [
  ...PROXY_VARIABLES,
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
] as const;

export interface ConnectorCommand extends ConnectorDirectories {
  executable: string;
  pluginRoot: string;
  entry: string;
  /** 设置里的代理和证书。 */
  network: Readonly<Record<string, string>>;
}

export interface ConnectorDirectories {
  /** 私有目录的真实路径：授权用的路径里有符号链接时，访问会全部被拒绝。 */
  directory: string;
  /** 放在私有目录里，只给这一个进程用，退出后删除。 */
  temporary: string;
}

/** 建好私有目录和临时目录。同一个账号可能还有另一个 Mcode 在用，只清理已经不在的 Mcode 留下的。 */
export async function prepareDirectories(path: string): Promise<ConnectorDirectories> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const directory = await realpath(path);
  for (const name of await readdir(directory)) {
    const owner = /^tmp-(\d+)-/u.exec(name)?.[1];
    if (owner && !isRunning(Number(owner))) await removeTemporary(join(directory, name));
  }
  return { directory, temporary: await mkdtemp(join(directory, `tmp-${process.pid}-`)) };
}

export async function removeTemporary(path: string): Promise<void> {
  // 删不掉时留到下次启动。
  await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 没有权限说明进程在，只是属于别的用户。
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** 启动失败时抛错；返回时进程已经存在。 */
export async function spawnConnector(
  command: ConnectorCommand,
): Promise<ChildProcessWithoutNullStreams> {
  const { directory, entry, executable } = command;
  const pluginRoot = await realpath(command.pluginRoot);
  // 权限参数把星号当通配符，路径里带星号会放开它前面的整个目录。
  if ([pluginRoot, directory].some((path) => path.includes("*")))
    throw new ConnectorError("internal");
  const bootstrap = process.platform === "win32" ? BOOTSTRAP + MEMORY_SELF_CHECK : BOOTSTRAP;
  const child = spawn(
    executable,
    [
      "--permission",
      `--allow-fs-read=${pluginRoot}`,
      `--allow-fs-read=${directory}`,
      `--allow-fs-write=${directory}`,
      // node:sqlite 不受 --permission 约束，能读写任何位置的数据库文件。
      "--no-experimental-sqlite",
      ...NETWORK_FLAGS,
      "--disable-sigusr1",
      `--max-old-space-size=${MAX_HEAP_MB}`,
      `--import=data:text/javascript,${encodeURIComponent(bootstrap)}`,
      entry,
    ],
    {
      cwd: directory,
      env: environment(command),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: shouldSpawnInDetachedProcessGroup(),
    },
  );
  // 启动失败时在这里抛出 error 事件带的错误。
  await once(child, "spawn");
  // 之后的 error 只可能是信号没发出去，结果由退出事件和下面的等待决定。
  child.on("error", () => undefined);
  return child;
}

/** 立即结束，返回时进程已经不在了；实在结束不掉时返回 false。 */
export async function terminateConnector(child: ChildProcessWithoutNullStreams): Promise<boolean> {
  if (hasExited(child)) return true;
  await terminateProcessTreeAndWait(child, {
    forceAfterMs: FORCE_AFTER_MS,
    waitAfterForceMs: WAIT_AFTER_FORCE_MS,
    windowsTaskkillTimeoutMs: TASKKILL_MS,
  });
  // 系统里没有 ps、查不到进程表时上面什么都不做。进程没退出，它的编号就不会被别人用，可以直接结束。
  if (!hasExited(child)) {
    child.kill("SIGKILL");
    await Promise.race([once(child, "exit"), delay(WAIT_AFTER_FORCE_MS, null, { ref: false })]);
  }
  return hasExited(child);
}

export function hasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function environment({ directory, temporary, network }: ConnectorCommand): Record<string, string> {
  return {
    // Mcode 自带的 Node 在 Electron 里，不加这个会被当成浏览器子进程启动。
    ELECTRON_RUN_AS_NODE: "1",
    // Electron 读 .asar 包里的文件时不检查 --permission。
    ELECTRON_NO_ASAR: "1",
    HOME: directory,
    USERPROFILE: directory,
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
    ...pick(process.env, LOCALE_VARIABLES),
    ...pick(network, NETWORK_VARIABLES),
    // 不加这个，Node 自带的 fetch 和 http 都不看代理变量。
    ...(PROXY_VARIABLES.some((name) => network[name]) ? { NODE_USE_ENV_PROXY: "1" } : {}),
  };
}

function pick(
  source: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = source[name];
      return value ? [[name, value]] : [];
    }),
  );
}
