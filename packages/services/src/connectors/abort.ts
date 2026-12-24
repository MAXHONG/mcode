/**
 * 对方不响应 signal 时，取消后也立即返回，不等它结束。graceMs 是取消后再给对方多少时间自己收尾：写请求可能
 * 已经发出去了，只有它知道结果。
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal, graceMs = 0): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const abort = () => {
      if (graceMs === 0) reject(signal.reason);
      else timer = setTimeout(() => reject(signal.reason), graceMs);
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
    });
  });
}

export async function* eachUntilAborted<T>(
  source: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    while (true) {
      const next = await untilAborted(iterator.next(), signal);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // 中止时它可能还卡在一次请求里，只通知收尾，不等。
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}
