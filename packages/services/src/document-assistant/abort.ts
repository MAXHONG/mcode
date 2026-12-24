import { connectorErrorCode } from "@mcode/shared";

/** 一次登录可能连着存几项，每存一项换一次会话。 */
const MAX_READS = 3;

/** 对方不响应 signal 时，取消后也立即返回，不等它结束。 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** 补授权、重新登录时会换会话，正在读的以 interrupted 结束：账号还好好的，再读一次就行。写入不能这样再来。 */
export async function readAgain<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  for (let reads = 1; ; reads += 1)
    try {
      return await read();
    } catch (error) {
      const isReplaced = connectorErrorCode(error) === "interrupted" && !signal.aborted;
      if (!isReplaced || reads >= MAX_READS) throw error;
    }
}
