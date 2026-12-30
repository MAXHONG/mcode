import { ConnectorError, type HostToConnector } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import type { RemoteWatchHandlers } from "#src/connectors/messages.js";
import { untilAborted } from "./abort.js";
import type { ConnectorProcesses } from "./connectorProcesses.js";
import { createHostMethods, type HostMethods, onNotification } from "./hostMethods.js";
import { emptySchema, grantStatesSchema } from "./messageSchemas.js";
import type { PluginProcess } from "./pluginProcess.js";
import type { RpcRequestOptions } from "./rpcConnection.js";
import { SecretLeases } from "./secretLeases.js";

const MAX_CALLS_PER_REPORT = 10_000;
const grantReport = z.object({ states: grantStatesSchema });
const usageReport = z.object({ calls: z.int().min(1).max(MAX_CALLS_PER_REPORT) });
const streamState = z.object({ state: z.enum(["live", "reconnecting"]) });

/** 一个会话用到的账号进程：第一次用到时启动，闲置一段时间收回，退出后下次用到再启动。 */
export class AccountProcess {
  /** 正在接收消息时，把连接器的提醒交给它。 */
  watcher: RemoteWatchHandlers | null = null;
  private current: Promise<PluginProcess> | null = null;
  private users = 0;
  private idle: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly processes: ConnectorProcesses,
    readonly context: ConnectorSessionContext,
  ) {}

  get timings() {
    return this.processes.timings;
  }

  /** 使用期间不会因为闲置被收回。 */
  async use<T>(signal: AbortSignal, run: (process: PluginProcess) => Promise<T>): Promise<T> {
    const release = this.hold();
    try {
      signal.throwIfAborted();
      return await run(await untilAborted(this.acquire(), signal));
    } finally {
      release();
    }
  }

  call<M extends keyof HostToConnector, T>(
    method: M,
    params: Parameters<HostToConnector[M]>[0],
    schema: z.ZodType<T>,
    options: RpcRequestOptions,
  ): Promise<T> {
    const timeoutMs = options.timeoutMs ?? this.timings.callMs;
    return this.use(options.signal, (process) =>
      process.request(method, params, schema, { ...options, timeoutMs }),
    );
  }

  /** 分几次完成的事（翻页、接收消息）整个过程都占着，直到调用返回的函数。 */
  hold(): () => void {
    this.users++;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.users--;
      this.scheduleReclaim();
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.idle) clearTimeout(this.idle);
    const process = await this.current?.catch(() => null);
    await process?.close();
  }

  private async acquire(): Promise<PluginProcess> {
    for (;;) {
      if (this.closed) throw new ConnectorError("interrupted");
      const current = this.current ?? this.start();
      const process = await current;
      if (!process.hasFailed) return process;
      // 它出错了但还没退完。另起一个，startForAccount 会等它退出。
      if (this.current === current) this.current = null;
    }
  }

  private start(): Promise<PluginProcess> {
    const starting = this.processes.startForAccount(this.context.accountId, {
      context: this.context,
      createMethods: () => this.createMethods(),
    });
    this.current = starting;
    const forget = () => {
      if (this.current === starting) this.current = null;
    };
    void starting.then((process) => process.exited.then(forget), forget);
    return starting;
  }

  private scheduleReclaim(): void {
    if (this.users > 0 || !this.current || this.closed) return;
    this.idle = setTimeout(() => {
      const reclaimed = this.current;
      this.current = null;
      void reclaimed?.then((process) => process.close()).catch(() => undefined);
    }, this.timings.idleMs);
    this.idle.unref();
  }

  private createMethods(): HostMethods {
    const { context } = this;
    const leases = new SecretLeases(context.secrets, this.timings.leaseMs);
    return createHostMethods({
      logger: context.logger,
      requests: leases.requests(),
      notifications: [
        onNotification("grants/report", grantReport, ({ states }) => context.reportGrants(states)),
        onNotification("usage/count", usageReport, ({ calls }) => context.countCalls?.(calls)),
        onNotification("messages/activity", emptySchema, () => this.watcher?.onActivity()),
        onNotification("messages/state", streamState, ({ state }) => this.watcher?.onState(state)),
      ],
      onClose: () => leases.close(),
    });
  }
}
