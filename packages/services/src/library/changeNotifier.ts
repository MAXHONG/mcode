import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { LIBRARY_BROADCAST_CHANNEL } from "./contract.js";

const PROGRESS_INTERVAL_MS = 400;

/** 通知界面重新读取。内容变化立即发；进度合并后发，最后一次不会丢。 */
export class ChangeNotifier {
  private sentAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly broadcast: (channel: string) => void,
    private readonly logger: ServiceLogger,
  ) {}

  changed(): void {
    this.cancel();
    this.sentAt = Date.now();
    try {
      this.broadcast(LIBRARY_BROADCAST_CHANNEL);
    } catch (error) {
      // 广播失败只影响界面刷新，不能中断整理。
      this.logger.warn(undefined, "library broadcast failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  progress(): void {
    if (this.timer) return;
    const wait = this.sentAt + PROGRESS_INTERVAL_MS - Date.now();
    if (wait <= 0) this.changed();
    else {
      this.timer = setTimeout(() => this.changed(), wait);
      this.timer.unref();
    }
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
