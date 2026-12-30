import { ConnectorError } from "@mcode/shared";
import type { ConnectorContext } from "#src/connectors/driver.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { PluginConnectorLaunch } from "../ports.js";
import type { ConnectorFault } from "./faults.js";
import type { HostMethods } from "./hostMethods.js";
import type { RuntimeTimings } from "./limits.js";
import { PluginProcess } from "./pluginProcess.js";
import type { ProcessLedger } from "./processLedger.js";

const MAX_CRASHES = 3;

/** 一个账号的进程。会话换新时账号还是同一个，出错次数要接着算。 */
interface AccountRecord {
  /** 启动和收尾排队进行：同一个账号不能有两个进程同时改私有目录和令牌。 */
  turn: Promise<unknown>;
  running: PluginProcess | null;
  crashedAt: number[];
  paused: { until: number; failure: ConnectorFault } | null;
}

interface StartInput {
  context: Omit<ConnectorContext, "fetch" | "now" | "toolsDirectory">;
  createMethods(): HostMethods;
}

/** 一个连接器的全部进程：登录中的，和每个账号一个的。停下以后不再启动，重新允许时另建一个。 */
export class ConnectorProcesses {
  private readonly stopped = new AbortController();
  private readonly starting = new Set<Promise<PluginProcess>>();
  private readonly running = new Set<PluginProcess>();
  private readonly accounts = new Map<string, AccountRecord>();
  private stopping: Promise<void> | null = null;

  constructor(
    private readonly launch: PluginConnectorLaunch,
    private readonly deps: {
      executable: string;
      ledger: ProcessLedger;
      logger: ServiceLogger;
      now(): number;
    },
    readonly timings: RuntimeTimings,
    /** 上一个版本的进程都退出以后完成。 */
    private readonly replaced: Promise<void>,
  ) {}

  get id(): string {
    return this.launch.descriptor.id;
  }

  startForSignIn(input: StartInput): Promise<PluginProcess> {
    return this.start("sign-in", input, () => undefined);
  }

  startForAccount(accountId: string, input: StartInput): Promise<PluginProcess> {
    const record = this.accounts.get(accountId) ?? newRecord();
    this.accounts.set(accountId, record);
    const started = record.turn.then(async () => {
      await record.running?.close();
      this.assertNotPaused(record);
      record.running = await this.start("account", input, (failure) => {
        if (failure) this.recordFailure(accountId, record, failure);
      });
      return record.running;
    });
    record.turn = started.catch(() => undefined);
    return started;
  }

  /**
   * 请全部进程退出，到时间强制结束。没有等到结果的调用报 reason，之后也不能再启动。可以重复调用，
   * 原因以第一次为准。
   */
  stop(reason: ConnectorError): Promise<void> {
    this.stopping ??= this.stopAll(reason);
    return this.stopping;
  }

  /** stop 之后还没有退出的，立即结束。 */
  terminate(): void {
    for (const process of this.running) void process.terminate();
  }

  private async stopAll(reason: ConnectorError): Promise<void> {
    // 正在启动的直接结束；已经在运行的先给它收尾的时间。
    this.stopped.abort(reason);
    await Promise.allSettled(this.starting);
    await Promise.all([...this.running].map((process) => process.close(reason)));
  }

  private async start(
    mode: "sign-in" | "account",
    { context, createMethods }: StartInput,
    onExit: (failure: ConnectorFault | null) => void,
  ): Promise<PluginProcess> {
    this.stopped.signal.throwIfAborted();
    const { launch, deps, timings } = this;
    const starting = PluginProcess.start({
      executable: deps.executable,
      pluginRoot: launch.pluginRoot,
      entry: launch.entry,
      verify: async () => {
        await this.replaced;
        // 以前的 Mcode 留下的进程可能还在用同一个账号的目录和令牌。
        await deps.ledger.sweep();
        await launch.verify();
      },
      ledger: deps.ledger,
      initialize: { connectorId: this.id, appVersion: context.appVersion, mode },
      directory: context.directory,
      proxyEnvironment: () => context.proxyEnvironment(),
      createMethods,
      logger: context.logger,
      timings,
      signals: { start: this.stopped.signal, lifetime: context.signal },
      onExit,
    });
    this.starting.add(starting);
    try {
      const process = await starting;
      this.running.add(process);
      void process.exited.then(() => this.running.delete(process));
      return process;
    } finally {
      this.starting.delete(starting);
    }
  }

  private assertNotPaused(record: AccountRecord): void {
    if (!record.paused) return;
    const { until, failure } = record.paused;
    const left = until - this.deps.now();
    // 系统时间被调回去时，不能因此停很久。
    if (left > 0 && left <= this.timings.cooldownMs)
      throw new ConnectorError("connector-disabled", { detail: failure, retryAt: until });
    record.paused = null;
    record.crashedAt = [];
  }

  private recordFailure(accountId: string, record: AccountRecord, failure: ConnectorFault): void {
    const now = this.deps.now();
    const { crashWindowMs, cooldownMs } = this.timings;
    record.crashedAt = [...record.crashedAt.filter((time) => now - time < crashWindowMs), now];
    // 连续返回不合格的内容，重新启动也不会好，不用等到第三次。其余的可能只是某一篇造成的。
    if (failure !== "invalid-output" && record.crashedAt.length < MAX_CRASHES) return;
    record.paused = { until: now + cooldownMs, failure };
    this.deps.logger.warn(undefined, "connector plugin paused", {
      connector: this.id,
      account: accountId,
      reason: failure,
      crashes: record.crashedAt.length,
      minutes: Math.round(cooldownMs / 60_000),
    });
  }
}

function newRecord(): AccountRecord {
  return { turn: Promise.resolve(), running: null, crashedAt: [], paused: null };
}
