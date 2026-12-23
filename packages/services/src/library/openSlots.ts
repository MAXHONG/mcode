interface Waiting {
  isUrgent(): boolean;
  start(): void;
}

/** 限制同时进行的数量；有人在等的先于后台的。排队期间变急的，下一个就轮到它。 */
export class OpenSlots {
  private running = 0;
  private readonly waiting: Waiting[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(isUrgent: () => boolean, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.running < this.limit) this.running += 1;
    else await this.enter(isUrgent, signal);
    try {
      return await task();
    } finally {
      // 名额直接交给下一个，不先放掉，否则刚来的会插到排队的前面。
      const urgent = this.waiting.findIndex((item) => item.isUrgent());
      const [next] = this.waiting.splice(Math.max(urgent, 0), 1);
      if (next) next.start();
      else this.running -= 1;
    }
  }

  private enter(isUrgent: () => boolean, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancel = () => {
        const index = this.waiting.indexOf(item);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        reject(signal.reason);
      };
      const item: Waiting = {
        isUrgent,
        start: () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.waiting.push(item);
    });
  }
}
