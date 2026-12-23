import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError } from "@mcode/shared";

/** 一次命令的输出远小于这个数；超过说明不正常。 */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const KILL_AFTER_MS = 2_000;
const ALIVE_CHECK_MS = 50;
/** 进程退出后，等管道里剩下的输出；后台总线可能继承了管道，不能一直等它关闭。 */
const DRAIN_MS = 500;

export interface ProcessRequest {
  file: string;
  args: readonly string[];
  directory: string;
  environment: Record<string, string>;
  /** 写完就关闭；null 时没有输入。 */
  input: string | null;
  /** 从启动算起最多运行多久，到点结束它。 */
  timeoutMs: number;
  signal: AbortSignal;
  /** 进程真的启动了；从这里开始，命令可能已经生效。 */
  onStart?: () => void;
  /** stderr 里每出现完整的一行调用一次；抛错会结束进程，并成为整次调用的失败。 */
  onNotice?: (line: string) => void;
}

export interface ProcessOutput {
  /** 被信号结束时为 null。 */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Mcode 退出时还在运行的子进程；它们没有自己结束的理由。 */
const running = new Set<ChildProcess>();
let watchingExit = false;

export function track(child: ChildProcess): void {
  if (!watchingExit) {
    watchingExit = true;
    process.once("exit", () => {
      for (const each of running) each.kill();
    });
  }
  running.add(child);
  child.once("exit", () => running.delete(child)).once("error", () => running.delete(child));
}

/** 先请它自己结束，不听就强制。 */
function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
  child.once("exit", () => clearTimeout(timer));
}

/** 停掉一个不是自己直接启动的进程，等到它结束，或者已经强制结束。 */
export async function stopDetached(pid: number, graceMs: number): Promise<void> {
  const deadline = performance.now() + graceMs;
  if (!signalTo(pid, "SIGTERM")) return;
  while (signalTo(pid, 0)) {
    if (performance.now() >= deadline) {
      signalTo(pid, "SIGKILL");
      return;
    }
    await delay(ALIVE_CHECK_MS);
  }
}

/** 进程已经不在时返回 false。 */
function signalTo(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, signal);
  } catch {
    return false;
  }
}

/**
 * 运行一条命令直到它退出，不经过 shell。退出码不为 0 不算失败，由调用方判断；取消时等进程真的结束了，
 * 才抛出 signal 的原因。
 */
export async function runProcess(request: ProcessRequest): Promise<ProcessOutput> {
  const { signal } = request;
  signal.throwIfAborted();
  const child = spawn(request.file, [...request.args], {
    cwd: request.directory,
    env: request.environment,
    stdio: [request.input === null ? "ignore" : "pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  track(child);
  if (request.onStart) child.once("spawn", request.onStart);
  let failure: { reason: unknown } | null = null;
  let timedOut = false;
  const fail = (reason: unknown) => {
    failure ??= { reason };
    stop(child);
  };
  const cancel = () => fail(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    stop(child);
  }, request.timeoutMs);

  let size = 0;
  const collect = (stream: NodeJS.ReadableStream | null): Buffer[] => {
    const chunks: Buffer[] = [];
    stream?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) fail(new ConnectorError("platform-changed"));
      else chunks.push(chunk);
    });
    return chunks;
  };
  const stdout = collect(child.stdout);
  const stderr = collect(child.stderr);
  if (request.onNotice) {
    const notify = request.onNotice;
    eachLine(child.stderr!, (line) => {
      if (failure) return;
      try {
        notify(line);
      } catch (error) {
        fail(error);
      }
    });
  }
  if (request.input !== null) {
    // 进程提前退出时写入会报错，结果以退出码为准。
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(request.input);
  }

  try {
    const exitCode = await exited(child);
    // 回调里改的，类型推断看不到。
    const failed = failure as { reason: unknown } | null;
    if (failed) throw failed.reason;
    return {
      exitCode,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
      timedOut,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

/** 等进程退出、管道读完。启动不了（文件没了、不允许执行）抛 tool-unavailable。 */
export function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("error", () => reject(new ConnectorError("tool-unavailable")));
    child.once("exit", (code) => {
      const timer = setTimeout(() => resolve(code), DRAIN_MS);
      child.once("close", () => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  });
}

/** 按行回调；跨块的半行接起来，最后没有换行的半行不回调。 */
export function eachLine(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  const decoder = new TextDecoder();
  let rest = "";
  stream.on("data", (chunk: Buffer) => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line.replace(/\r$/u, ""));
  });
}
