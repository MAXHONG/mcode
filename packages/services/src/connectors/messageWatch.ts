import { ConnectorError } from "@mcode/shared";
import type { RemoteWatchHandlers } from "./messages.js";
import { backoffMinutes } from "./schedule.js";

interface MessageWatchOptions {
  /** 订阅平台的推送，一直运行到 signal 中止。 */
  subscribe(handlers: RemoteWatchHandlers, signal: AbortSignal): Promise<void>;
  minuteMs: number;
  /** 该去拉一次了：有新消息（连着来的已经合并），或刚接通，断开期间的推送不会补发。 */
  onPull(): void;
  /** 平台不让订阅，或驱动放弃了；第几次。 */
  onEnded(error: unknown, failures: number): void;
}

/** 一个账号的实时推送。断线由驱动自己重连；彻底结束的过一会儿再订阅，期间改为定时收取。 */
export class MessageWatch {
  private subscription: AbortController | null = null;
  private connected = false;
  private droppedAt: number | null = null;
  private failures = 0;
  /** 上次彻底结束的时间；失败几次就等多久再订阅。 */
  private endedAt = 0;
  private merging: NodeJS.Timeout | null = null;

  constructor(private readonly options: MessageWatchOptions) {}

  /** 断开不到一分钟的仍然算，多半马上就会重连。 */
  get live(): boolean {
    if (this.connected) return true;
    const { minuteMs } = this.options;
    return this.droppedAt !== null && Math.abs(Date.now() - this.droppedAt) < minuteMs;
  }

  /** 没有在订阅、也不用再等时订阅。可以反复调用。 */
  start(): void {
    if (this.subscription || this.resting) return;
    const subscription = new AbortController();
    this.subscription = subscription;
    const current = () => this.subscription === subscription;
    const handlers: RemoteWatchHandlers = {
      onActivity: () => {
        if (current()) this.merge();
      },
      onState: (state) => {
        if (!current()) return;
        if (state === "live") this.connect();
        else this.drop();
      },
    };
    this.options
      .subscribe(handlers, subscription.signal)
      .then(
        () => null,
        (error: unknown) => error,
      )
      .then((error) => {
        if (current()) this.end(error);
      });
  }

  stop(): void {
    const { subscription } = this;
    this.subscription = null;
    subscription?.abort(new ConnectorError("interrupted"));
    this.connected = false;
    this.droppedAt = null;
    if (this.merging) clearTimeout(this.merging);
    this.merging = null;
  }

  private get resting(): boolean {
    const waitMs = backoffMinutes(this.failures) * this.options.minuteMs;
    return this.failures > 0 && Math.abs(Date.now() - this.endedAt) < waitMs;
  }

  private end(error: unknown): void {
    this.subscription = null;
    this.drop();
    // 会话因为换了凭证被关掉，不是平台的问题，马上重新订阅。
    if (error instanceof ConnectorError && error.code === "interrupted") return;
    this.failures++;
    this.endedAt = Date.now();
    this.options.onEnded(error, this.failures);
  }

  private connect(): void {
    this.failures = 0;
    this.droppedAt = null;
    if (this.connected) return;
    this.connected = true;
    this.options.onPull();
  }

  private drop(): void {
    if (this.connected) this.droppedAt = Date.now();
    this.connected = false;
  }

  private merge(): void {
    if (this.merging) return;
    // 两秒。
    this.merging = setTimeout(() => {
      this.merging = null;
      this.options.onPull();
    }, this.options.minuteMs / 30);
    this.merging.unref();
  }
}
