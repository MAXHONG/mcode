import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  CONNECTOR_PROTOCOL_VERSION,
  ConnectorError,
  type HostToConnector,
  type InitializeParams,
} from "@mcode/shared";
import { z } from "zod";
import type { ConnectorLogger } from "#src/connectors/driver.js";
import {
  type ConnectorDirectories,
  hasExited,
  MEMORY_EXIT_CODE,
  prepareDirectories,
  removeTemporary,
  spawnConnector,
  terminateConnector,
} from "./childProcess.js";
import { type ConnectorFault, connectorFailed } from "./faults.js";
import type { HostMethods } from "./hostMethods.js";
import { MAX_MEMORY_MB, type RuntimeTimings } from "./limits.js";
import type { ProcessLedger } from "./processLedger.js";
import { sacrificeFirst, watchMemory } from "./processMemory.js";
import { RpcConnection, type RpcRequestOptions } from "./rpcConnection.js";

/** 连续这么多次返回不合格的内容，就停下它。 */
const MAX_INVALID_IN_A_ROW = 3;
const MAX_MISSED_PINGS = 3;

export interface PluginProcessOptions {
  executable: string;
  pluginRoot: string;
  entry: string;
  /** 每次启动之前重新核对内容，和用户允许的那一份不同时抛错。 */
  verify(): Promise<void>;
  initialize: Omit<InitializeParams, "protocolVersion" | "directory">;
  directory: string;
  proxyEnvironment(): Promise<Record<string, string>>;
  createMethods(): HostMethods;
  ledger: ProcessLedger;
  logger: ConnectorLogger;
  timings: RuntimeTimings;
  /** 中止时立即结束，不等它收尾；start 在启动完成之前有效，lifetime 一直有效。 */
  signals: { start: AbortSignal; lifetime: AbortSignal };
  /** 退出后调用一次；是我们请它退出的时候 failure 为 null。 */
  onExit(failure: ConnectorFault | null): void;
}

const initialized = z.object({ protocolVersion: z.literal(CONNECTOR_PROTOCOL_VERSION) });

/** 一个正在运行的连接器进程，从启动到退出。 */
export class PluginProcess {
  /** 退出、读完它最后的输出并且收拾好以后完成，不会失败。 */
  readonly exited: Promise<void>;
  private readonly connection: RpcConnection;
  private readonly methods: HostMethods;
  private readonly startedAt = performance.now();
  private failure: ConnectorFault | null = null;
  private invalidInARow = 0;
  private stderrLines = 0;
  private pings: NodeJS.Timeout | null = null;
  private readonly stopWatchingMemory: () => void;
  /** 登记完成；退出以后才能删掉记录。 */
  private readonly recorded: Promise<void>;
  private closing: Promise<void> | null = null;
  /** 是我们请它停的时候，还没有回应的调用报这个错。 */
  private closeReason = new ConnectorError("interrupted");
  private terminating: Promise<void> | null = null;

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly directories: ConnectorDirectories,
    private readonly options: PluginProcessOptions,
  ) {
    this.methods = options.createMethods();
    this.connection = new RpcConnection(child.stdout, child.stdin, {
      request: (method, params, signal) => this.methods.request(method, params, signal),
      notification: (method, params) => {
        if (!this.methods.notify(method, params)) this.noteInvalid(method);
      },
      onFault: (fault) => this.noteInvalid(fault),
      onBroken: (breakage) => this.fail("invalid-output", breakage),
    });
    // 它写到标准错误的内容可能有正文和令牌，只数有多少行。
    child.stderr.on("data", (chunk: Buffer) => {
      for (const byte of chunk) if (byte === 0x0a) this.stderrLines++;
    });
    child.stderr.on("error", () => undefined);
    this.recorded = options.ledger.add(this.pid);
    this.stopWatchingMemory = watchMemory(
      this.pid,
      { limitBytes: MAX_MEMORY_MB * 1024 * 1024, everyMs: options.timings.memoryMs },
      () => this.fail("too-much-memory"),
    );
    void sacrificeFirst(this.pid).catch(() => {
      // 刚启动就退出了，没有什么可设的。
      if (!hasExited(child)) options.logger.warn("connector plugin memory priority not set");
    });
    this.exited = new Promise<void>((resolve) => child.once("close", () => resolve())).then(() =>
      this.finish(),
    );
  }

  /** 私有目录的真实路径。 */
  get directory(): string {
    return this.directories.directory;
  }

  /** 启动成功的进程一定有编号。 */
  private get pid(): number {
    return this.child.pid ?? 0;
  }

  /** 它自己退出、没有回应或内容不合格，不是我们请它停的。 */
  get hasFailed(): boolean {
    return this.failure !== null;
  }

  static async start(options: PluginProcessOptions): Promise<PluginProcess> {
    const { executable, pluginRoot, entry, logger, signals } = options;
    await options.verify();
    const network = await options.proxyEnvironment();
    signals.start.throwIfAborted();
    signals.lifetime.throwIfAborted();
    const directories = await prepareDirectories(options.directory);
    const command = { executable, pluginRoot, entry, network, ...directories };
    const child = await spawnConnector(command).catch(async (error: unknown) => {
      await removeTemporary(directories.temporary);
      if (error instanceof ConnectorError) throw error;
      const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
      logger.warn("connector plugin not started", { code });
      throw new ConnectorError("internal");
    });
    const running = new PluginProcess(child, directories, options);
    const release = running.terminateOn(signals.start);
    void running.exited.then(running.terminateOn(signals.lifetime));
    try {
      await running.initialize();
      return running;
    } catch (error) {
      await running.terminate();
      signals.start.throwIfAborted();
      signals.lifetime.throwIfAborted();
      throw error;
    } finally {
      release();
    }
  }

  /** 调用一个方法，结果按 schema 逐字段核对。 */
  async request<M extends keyof HostToConnector, T>(
    method: M,
    params: Parameters<HostToConnector[M]>[0],
    schema: z.ZodType<T>,
    options: RpcRequestOptions,
  ): Promise<T> {
    const result = await this.connection
      .request(method, params, options)
      .catch((error: unknown) => {
        // 请它退出时，它可能先回答“中断了”才退出；原因以我们的为准。
        const isStopping = error instanceof ConnectorError && error.code === "interrupted";
        throw this.closing && isStopping ? this.closeReason : error;
      });
    const parsed = schema.safeParse(result);
    if (parsed.success) {
      this.invalidInARow = 0;
      return parsed.data;
    }
    // 只记字段的位置，不记内容。
    this.noteInvalid(method, parsed.error.issues[0]?.path.join("."));
    throw connectorFailed("invalid-output");
  }

  /** 先请它自己退出，到时间还在就强制结束。可以重复调用，原因以第一次为准。 */
  close(reason = this.closeReason): Promise<void> {
    if (!this.closing) {
      this.closeReason = reason;
      this.closing = this.shutDown();
    }
    return this.closing;
  }

  private async shutDown(): Promise<void> {
    if (!hasExited(this.child) && !this.terminating) {
      // 收尾期间照常回应它：刚换到的新令牌要来得及存下来。
      void this.connection
        .control("shutdown")
        .catch(() => undefined)
        .then(() => this.child.stdin.end());
      const { shutdownMs } = this.options.timings;
      await Promise.race([this.exited, delay(shutdownMs, null, { ref: false })]);
    }
    await this.terminate();
  }

  /** 立即结束。 */
  terminate(): Promise<void> {
    this.terminating ??= this.forceExit();
    this.closing ??= this.terminating;
    return this.terminating;
  }

  private terminateOn(signal: AbortSignal): () => void {
    const stop = () => void this.terminate();
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    return () => signal.removeEventListener("abort", stop);
  }

  private async forceExit(): Promise<void> {
    if (await terminateConnector(this.child)) await this.exited;
    else this.options.logger.warn("connector plugin still running", { pid: this.pid });
  }

  private async initialize(): Promise<void> {
    const { initialize, signals, timings } = this.options;
    const params = {
      ...initialize,
      protocolVersion: CONNECTOR_PROTOCOL_VERSION,
      directory: this.directory,
    };
    const timer = setTimeout(() => this.fail("unresponsive"), timings.initializeMs);
    try {
      await this.request("initialize", params, initialized, { signal: signals.start });
    } catch (error) {
      // 第一句话就答不上来，或者说的是别的版本，再试也一样。
      this.fail("invalid-output");
      throw error;
    } finally {
      clearTimeout(timer);
    }
    this.startPinging();
    this.options.logger.info("connector plugin started", {
      mode: initialize.mode,
      pid: this.pid,
      elapsedMs: Math.round(performance.now() - this.startedAt),
    });
  }

  /** 按次数而不是按时间算：电脑睡眠之后醒来，不会误以为它很久没有回应。 */
  private startPinging(): void {
    let answered = true;
    let missed = 0;
    const heard = () => {
      answered = true;
    };
    this.pings = setInterval(() => {
      if (!answered) {
        if (++missed >= MAX_MISSED_PINGS) this.fail("unresponsive");
        return;
      }
      answered = false;
      missed = 0;
      void this.connection.control("ping").then(heard, heard);
    }, this.options.timings.pingMs);
    this.pings.unref();
  }

  private noteInvalid(what: string, field?: string): void {
    this.invalidInARow++;
    this.options.logger.warn("connector plugin output rejected", {
      what,
      ...(field ? { field } : {}),
      inARow: this.invalidInARow,
    });
    if (this.invalidInARow >= MAX_INVALID_IN_A_ROW) this.fail("invalid-output");
  }

  private fail(failure: ConnectorFault, detail?: string): void {
    if (this.closing || this.failure) return;
    this.failure = failure;
    if (detail) this.options.logger.warn("connector plugin broke the protocol", { detail });
    this.connection.close(connectorFailed(failure));
    // 它可能还在一直要内存，不能先等它收尾。
    if (failure === "too-much-memory") this.child.kill("SIGKILL");
    void this.terminate();
  }

  private async finish(): Promise<void> {
    const { child, options } = this;
    // 没有人请它退出。
    if (!this.closing)
      this.failure ??= child.exitCode === MEMORY_EXIT_CODE ? "too-much-memory" : "crashed";
    if (this.pings) clearInterval(this.pings);
    this.stopWatchingMemory();
    this.connection.close(this.failure ? connectorFailed(this.failure) : this.closeReason);
    this.methods.close();
    options.logger.info("connector plugin exited", {
      mode: options.initialize.mode,
      pid: this.pid,
      reason: this.failure ?? "requested",
      code: child.exitCode ?? child.signalCode ?? "unknown",
      upMs: Math.round(performance.now() - this.startedAt),
      stderrLines: this.stderrLines,
      ...this.methods.counts(),
    });
    options.onExit(this.failure);
    await this.recorded;
    await Promise.all([
      options.ledger.remove(this.pid),
      removeTemporary(this.directories.temporary),
    ]);
  }
}
