import type { Peer } from "./peer.js";

const FLUSH_MS = 2_000;

/** 每发一次平台请求记一次，攒一会儿再报。回应 Mcode 之前先报完，它据此判断本月次数够不够。 */
export class UsageCounter {
  private calls = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly peer: Peer) {}

  count(): void {
    this.calls++;
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS).unref();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.calls === 0) return;
    this.peer.notify("usage/count", { calls: this.calls });
    this.calls = 0;
  }
}
