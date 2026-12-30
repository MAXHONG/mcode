import { ConnectorError } from "../connectorError.js";
import { untilAborted } from "./abort.js";

/** 协议的上限：一页最多 200 项。 */
const MAX_ITEMS = 200;
/** 有内容以后最多再等这么久，把后面的小批次并进同一页：有的平台一个文件夹一批，一批只有几篇。 */
const GATHER_MS = 1_000;
/** 连接器还在翻目录、一时没有新内容时，隔这么久先回一个空页，免得 Mcode 以为卡住了。 */
const HEARTBEAT_MS = 20_000;
/** Mcode 放弃列目录时不会通知，闲置这么久就收掉。 */
const IDLE_MS = 15 * 60_000;
const MAX_OPEN = 16;

/** 协议里一页的内容，不含 nextCursor 和 complete。只有收消息时有 gaps。 */
interface Batch {
  items: readonly unknown[];
  gaps?: readonly unknown[];
}

interface Listing<P extends Batch> {
  iterator: AsyncIterator<P>;
  /** 已经要了、还没有交出去的下一批：没等到的下次接着等，放不下的留给下一页。 */
  upcoming: Promise<IteratorResult<P>> | null;
  controller: AbortController;
  sequence: number;
  idle: NodeJS.Timeout;
}

/**
 * 把“一批一批给”的列表变成带 cursor 的分页。迭代器留在内存里，cursor 只在本进程有效：
 * 进程重启以后 Mcode 拿旧 cursor 来问，回应 interrupted，由它从头再列。
 */
export class ListingPages {
  private readonly listings = new Map<string, Listing<Batch>>();
  private nextKey = 1;

  /** empty 是没有内容的一页，带齐协议要求的字段。 */
  async next<P extends Batch>(
    cursor: string | null,
    start: (signal: AbortSignal) => AsyncIterable<P>,
    empty: P,
    signal: AbortSignal,
  ): Promise<P & { nextCursor?: string; complete?: true }> {
    const key = cursor === null ? this.begin(start) : this.resume(cursor);
    const listing = this.listings.get(key) as Listing<P>;
    clearTimeout(listing.idle);
    try {
      const { page, done } = await gather(listing, empty, signal);
      if (!done) return { ...page, nextCursor: this.advance(key, listing) };
      this.drop(key);
      return { ...page, complete: true };
    } catch (error) {
      this.drop(key);
      throw error;
    }
  }

  closeAll(): void {
    for (const key of this.listings.keys()) this.drop(key);
  }

  private begin(start: (signal: AbortSignal) => AsyncIterable<Batch>): string {
    const [oldest] = this.listings.keys();
    if (oldest !== undefined && this.listings.size >= MAX_OPEN) this.drop(oldest);
    const key = String(this.nextKey++);
    const controller = new AbortController();
    const iterator = start(controller.signal)[Symbol.asyncIterator]();
    this.listings.set(key, {
      iterator,
      upcoming: null,
      controller,
      sequence: 0,
      idle: this.idleTimer(key),
    });
    return key;
  }

  private resume(cursor: string): string {
    const [key = "", sequence] = cursor.split(".");
    if (String(this.listings.get(key)?.sequence) !== sequence)
      throw new ConnectorError("interrupted");
    return key;
  }

  private advance(key: string, listing: Listing<Batch>): string {
    listing.sequence++;
    listing.idle = this.idleTimer(key);
    return `${key}.${listing.sequence}`;
  }

  private idleTimer(key: string): NodeJS.Timeout {
    return setTimeout(() => this.drop(key), IDLE_MS).unref();
  }

  private drop(key: string): void {
    const listing = this.listings.get(key);
    if (!listing) return;
    this.listings.delete(key);
    clearTimeout(listing.idle);
    listing.controller.abort(new ConnectorError("interrupted"));
    // 可能还卡在一次请求里：只通知收尾，不等。
    void listing.upcoming?.catch(() => undefined);
    void Promise.resolve(listing.iterator.return?.()).catch(() => undefined);
  }
}

/** 收够一页、等得够久、或者列完了就返回。 */
async function gather<P extends Batch>(
  listing: Listing<P>,
  empty: P,
  signal: AbortSignal,
): Promise<{ page: P; done: boolean }> {
  let page = empty;
  let timeUp = AbortSignal.timeout(HEARTBEAT_MS);
  while (true) {
    listing.upcoming ??= listing.iterator.next();
    let step: IteratorResult<P>;
    try {
      step = await untilAborted(listing.upcoming, AbortSignal.any([signal, timeUp]));
    } catch (error) {
      if (signal.aborted) throw error;
      // 出错之前收到的先交出去，下次来要时再报这个错。
      if (timeUp.aborted || !isEmpty(page)) return { page, done: false };
      throw error;
    }
    if (step.done) return { page, done: true };
    const joined = join(page, step.value);
    if (!joined) return { page, done: false };
    if (isEmpty(page) && !isEmpty(joined)) timeUp = AbortSignal.timeout(GATHER_MS);
    page = joined;
    listing.upcoming = null;
  }
}

function isEmpty({ items, gaps = [] }: Batch): boolean {
  return items.length + gaps.length === 0;
}

/** 放不下时返回 null。 */
function join<P extends Batch>(page: P, batch: P): P | null {
  const items = [...page.items, ...batch.items];
  const gaps = [...(page.gaps ?? []), ...(batch.gaps ?? [])];
  if (items.length > MAX_ITEMS || gaps.length > MAX_ITEMS) return null;
  return { ...page, items, ...(page.gaps ? { gaps } : {}) };
}

/** 切成放得进一页的大小。空的也保留一份。 */
export function split<T>(items: readonly T[]): T[][] {
  return Array.from({ length: Math.max(1, Math.ceil(items.length / MAX_ITEMS)) }, (_, index) =>
    items.slice(index * MAX_ITEMS, (index + 1) * MAX_ITEMS),
  );
}
