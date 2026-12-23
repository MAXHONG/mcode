import { spawn } from "node:child_process";
import { ConnectorError } from "@mcode/shared";
import type { RemoteWatchHandlers } from "../../connectors/messages.js";
import { isObject } from "../shape.js";
import type { DwsClient } from "./client.js";
import { dws } from "./commands.js";
import { eachLine, exited, stopDetached, track } from "./process.js";
import { classify, DwsFailure, parseObject, readReport } from "./report.js";

const RESTART_MS = [1_000, 2_000, 5_000, 15_000, 30_000, 60_000] as const;
/** 连上并稳定了这么久，之后再断开就重新从最短的间隔开始。 */
const STABLE_MS = 60_000;
/** 核心关闭会话只等一秒，之后就删掉账号目录，监听进程和总线都要在那之前结束。 */
const CLOSE_GRACE_MS = 900;
/** 只为判断退出原因保留 stderr 的最后一段。 */
const TAIL_CHARS = 16 * 1024;

interface Listener {
  onActivity(): void;
  report(connected: boolean): void;
}

/**
 * 实时提醒。dws 收到事件时只说“有新消息”，内容由调用方去补拉：断线期间的事件平台不保证补发。
 * 自己发的消息不会推送。
 */
export class MessageWatch {
  private readonly active = new Set<Promise<void>>();
  private readonly closing = new AbortController();

  constructor(
    private readonly client: DwsClient,
    private readonly delay: (ms: number, signal: AbortSignal) => Promise<void>,
  ) {}

  /** 一直运行到 signal 中止，中止后正常返回。平台拒绝订阅、登录失效时抛错，不反复重试。 */
  run(handlers: RemoteWatchHandlers, signal: AbortSignal): Promise<void> {
    const ending = AbortSignal.any([signal, this.closing.signal]);
    let live = false;
    const report = (connected: boolean) => {
      // 第一次连上之前没有断线可言。
      if (connected === live) return;
      live = connected;
      handlers.onState(connected ? "live" : "reconnecting");
    };
    const work = this.keepRunning({ onActivity: handlers.onActivity, report }, ending);
    const settled = work.catch(() => undefined).finally(() => this.active.delete(settled));
    this.active.add(settled);
    return work;
  }

  /** 停止监听，等进程和总线都结束。 */
  async close(): Promise<void> {
    this.closing.abort();
    await Promise.all(this.active);
  }

  private async keepRunning(listener: Listener, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      const startedAt = this.client.now();
      try {
        const notBefore = await this.consume(listener, signal);
        if (signal.aborted) return;
        if (this.client.now() - startedAt >= STABLE_MS) attempt = 0;
        listener.report(false);
        const pause = Math.max(
          RESTART_MS[Math.min(attempt++, RESTART_MS.length - 1)]!,
          (notBefore ?? 0) - this.client.now(),
        );
        this.client.logger.info("dingtalk-watch-restarting", { waitMs: pause });
        await this.delay(pause, signal);
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
    }
  }

  /**
   * 运行一次，直到进程结束。返回最早什么时候可以重来，抛错表示不该再试。
   *
   * dws 另外留了一个后台总线，它不随监听进程退出，还会接着收事件，所以监听一结束就把它也停掉。
   * 不用 event stop：那条命令要联网、要登录有效，还会把已经删掉的账号目录重新建出来。
   */
  private async consume(listener: Listener, signal: AbortSignal): Promise<number | null> {
    const file = await this.client.executable();
    signal.throwIfAborted();
    const launch = await this.client.launch(dws.watch());
    signal.throwIfAborted();
    // stdin 要一直开着，关上就是让它正常结束。
    const child = spawn(file, [...launch.args], {
      cwd: launch.directory,
      env: launch.environment,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    track(child);
    child.stdin.on("error", () => undefined);
    let bus: number | null = null;
    let busEnded: Promise<void> | null = null;
    const stopBus = async () => {
      if (bus !== null) await (busEnded ??= stopDetached(bus, CLOSE_GRACE_MS));
    };
    // 关上 stdin 让它自己结束：它总会先说出总线是谁，走之前还会取消平台上的订阅。来不及的强制结束，
    // 订阅留在平台上，下次接着用。
    const close = () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), CLOSE_GRACE_MS);
      child.once("exit", () => clearTimeout(timer));
      void stopBus();
    };
    signal.addEventListener("abort", close, { once: true });
    let tail = "";
    eachLine(child.stdout, (line) => {
      if (parseObject(line)) listener.onActivity();
    });
    eachLine(child.stderr, (line) => {
      tail = `${tail}${line}\n`.slice(-TAIL_CHARS);
      bus ??= busProcess(line);
      if (signal.aborted) void stopBus();
      const state = transportState(line);
      if (state !== null) listener.report(state === "connected");
    });
    let exitCode: number | null;
    try {
      exitCode = await exited(child);
    } finally {
      signal.removeEventListener("abort", close);
      await stopBus();
    }
    if (signal.aborted || exitCode === 0 || exitCode === null) return null;
    return this.explainExit(exitCode, tail, signal);
  }

  /**
   * 登录失效和平台明确拒绝时抛错，断网、进程异常都重来。dws 会记住失败的订阅，在它说的时间之前
   * 再试只会被它自己挡住，管理员刚放行时也一样。
   */
  private async explainExit(
    exitCode: number,
    stderr: string,
    signal: AbortSignal,
  ): Promise<number | null> {
    const report = readReport({ exitCode, stdout: "", stderr, timedOut: false }, null);
    const failure = classify(report, this.client.now());
    this.client.logger.warn("dingtalk-watch-ended", { code: failure.code, ...failure.fields });
    const { retryAt, traceId } = report;
    if (report.reason.startsWith("personal_subscription_")) {
      if (!report.hopeless) return retryAt;
      throw new ConnectorError("platform-failed", {
        detail: "subscription-refused",
        traceId,
        ...(retryAt === null ? {} : { retryAt }),
      });
    }
    if (failure.kind === "unauthorized") {
      await this.client
        .confirmSignedIn({ signal, priority: "background" })
        .catch((error: unknown) => {
          if (!(error instanceof DwsFailure) || error.kind !== "transient") throw error;
        });
    } else if (exitCode === 2 || exitCode === 3 || exitCode === 4) throw failure;
    return retryAt;
  }
}

/** 订阅建好时，dws 说明总线是哪个进程。 */
function busProcess(line: string): number | null {
  const pid = /^\[event\] ready .*\bbus_pid=([1-9]\d{0,9})\b/u.exec(line)?.[1];
  return pid ? Number(pid) : null;
}

/** ready 只表示订阅建好了；连没连上以 transport 那一行为准。 */
function transportState(line: string): string | null {
  const [, json] = /^\[event\] transport (\{.*\})\s*$/u.exec(line) ?? [];
  const transport = json ? parseObject(json) : null;
  return isObject(transport) && typeof transport.state === "string" ? transport.state : null;
}
