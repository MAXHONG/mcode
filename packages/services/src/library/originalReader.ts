import { LibraryError, type LibraryDocument } from "@mcode/shared";
import type { LibraryParser, ParsedDocument } from "#src/library-parse/contract.js";
import { type DocumentRow, toDocument } from "./documentRows.js";
import type { SourceMonitor } from "./sourceMonitor.js";

const MAX_CACHED_DOCUMENTS = 6;
const MAX_CACHED_CHARS = 8_000_000;

interface PendingParse {
  promise: Promise<ParsedDocument>;
  controller: AbortController;
  waiting: number;
}

/**
 * 打开原文并解析。核对一条答案会连续多次打开同一份文档，因此保留最近几份解析结果；
 * 只在内存里，键包含大小和修改时间，原文件一变就不再命中。
 */
export class OriginalReader {
  private readonly cache = new Map<string, ParsedDocument>();
  private readonly pending = new Map<string, PendingParse>();

  constructor(
    private readonly parser: LibraryParser,
    private readonly monitor: SourceMonitor,
  ) {}

  async open(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<{ document: LibraryDocument; parsed: ParsedDocument }> {
    const row = await this.monitor.check(documentId);
    signal?.throwIfAborted();
    if (!row) throw new LibraryError("not-found");
    if (row.source_state === "missing" || !row.source_path)
      throw new LibraryError("file-not-found");
    const key = `${row.id}:${row.source_modified_at}:${row.size_bytes}`;
    const cached = this.cache.get(key);
    const parsed = cached ?? (await this.parse(key, row, row.source_path, signal));
    this.remember(key, parsed);
    return { document: toDocument(row), parsed };
  }

  private remember(key: string, parsed: ParsedDocument): void {
    this.cache.delete(key);
    if (parsed.charCount > MAX_CACHED_CHARS) return;
    this.cache.set(key, parsed);
    let chars = [...this.cache.values()].reduce((sum, item) => sum + item.charCount, 0);
    for (const [oldKey, old] of this.cache) {
      if (this.cache.size <= MAX_CACHED_DOCUMENTS && chars <= MAX_CACHED_CHARS) break;
      this.cache.delete(oldKey);
      chars -= old.charCount;
    }
  }

  /** 同一份文档同时只解析一次；每个调用方可以单独取消，都取消时才停止解析。 */
  private async parse(
    key: string,
    row: DocumentRow,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<ParsedDocument> {
    let pending = this.pending.get(key);
    if (!pending) {
      const controller = new AbortController();
      const promise = this.parser
        .parse({ filePath, format: row.format, signal: controller.signal })
        .finally(() => this.forget(key, controller));
      pending = { promise, controller, waiting: 0 };
      this.pending.set(key, pending);
    }
    pending.waiting += 1;
    try {
      return await withSignal(pending.promise, signal);
    } finally {
      pending.waiting -= 1;
      if (pending.waiting === 0 && this.forget(key, pending.controller))
        pending.controller.abort(new LibraryError("interrupted"));
    }
  }

  /** 只移除自己那一次解析；已经结束或被新的一次取代时返回 false。 */
  private forget(key: string, controller: AbortController): boolean {
    return this.pending.get(key)?.controller === controller && this.pending.delete(key);
  }
}

function withSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
