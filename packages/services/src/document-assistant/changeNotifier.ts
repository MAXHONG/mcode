import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { DOCUMENT_ASSISTANT_BROADCAST_CHANNEL } from "./contract.js";

const MIN_INTERVAL_MS = 500;

/** 通知界面重新读取。第一次立即发，密集的变化合并成一次，最后一次不会丢。 */
export class ChangeNotifier {
  private sentAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly broadcast: (channel: string) => void,
    private readonly logger: ServiceLogger,
  ) {}

  changed(): void {
    if (this.timer || this.closed) return;
    const wait = this.sentAt + MIN_INTERVAL_MS - Date.now();
    // 系统时间被往回调时 wait 会很大，按最长间隔算。
    if (wait <= 0) this.send();
    else {
      this.timer = setTimeout(() => this.send(), Math.min(wait, MIN_INTERVAL_MS));
      this.timer.unref();
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private send(): void {
    this.timer = null;
    this.sentAt = Date.now();
    try {
      this.broadcast(DOCUMENT_ASSISTANT_BROADCAST_CHANNEL);
    } catch (error) {
      // 广播失败只影响界面刷新，不能中断正在做的任务。
      this.logger.warn(undefined, "document assistant broadcast failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
    }
  }
}
